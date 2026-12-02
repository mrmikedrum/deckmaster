package deckmaster.engine;

import forge.util.AITimeoutTracker;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.SynchronousQueue;

/**
 * Hands a decision from the parked game thread to the server, and the answer back. The server only
 * touches game state while the game thread is parked here or finished, so state is never read or
 * changed concurrently.
 */
final class Channel {
    /**
     * What the game thread receives instead of an answer: the session ended, or the state changed under
     * the decision (a restore or an override) and the decision should be asked again.
     */
    static class Interrupt extends RuntimeException {
        final boolean restored;

        Interrupt(boolean restored) {
            this(restored, restored ? "state changed" : "session ended");
        }

        Interrupt(boolean restored, String message) {
            super(message, null, false, false);
            this.restored = restored;
        }
    }

    /** A fork's replay reached a decision other than the one recorded next: it isn't the same game. */
    static final class Drift extends Interrupt {
        Drift(String message) {
            super(false, message);
        }
    }

    /** The answer that hands a decision to Forge's AI. */
    static final Object DEFER = new Object();

    /** A parked decision and its number: strictly increasing per session, so a client's answer names what it saw. */
    record Parked(Decision decision, long id, Map<Integer, Map<String, Object>> castCosts, DraftPreview preview) {
    }

    private record Submission(List<Integer> picks, CompletableFuture<String> result) {}

    /** All seats sharing a live Forge game also share its capture and teardown gate. */
    static final class CaptureGate {
        volatile boolean closed;
    }

    CaptureGate captureGate = new CaptureGate();
    private final Map<List<Integer>, Map<String, Object>> previews = new LinkedHashMap<>();

    private final SynchronousQueue<Object> answers = new SynchronousQueue<>();
    private Parked pending;
    private long asked;
    private boolean finished;
    private String by = "agent";
    private Double confidence;

    /** Game thread: publish the decision and park until it is answered; null when handed to the AI. */
    List<Integer> ask(Decision decision) {
        return ask(decision, Map.of(), null);
    }

    @SuppressWarnings("unchecked")
    List<Integer> ask(Decision decision, Map<Integer, Map<String, Object>> castCosts, DraftPreview preview) {
        Parked parked;
        synchronized (this) {
            previews.clear();
            pending = parked = new Parked(decision, ++asked, castCosts, preview);
            notifyAll();
        }
        while (true) {
            Object answer;
            try {
                answer = answers.take();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new Interrupt(false);
            }
            if (answer instanceof Interrupt interrupt) {
                throw interrupt;
            }
            if (answer == DEFER) {
                return null;
            }
            if (!(answer instanceof Submission submission)) {
                return (List<Integer>) answer;
            }
            String reason;
            try {
                synchronized (captureGate) {
                    if (captureGate.closed) {
                        throw new Interrupt(false);
                    }
                    reason = preview.pay(submission.picks());
                    if (reason != null) {
                        synchronized (this) {
                            previews.clear();
                            // The client keeps its decision id, but pre-payment captures are stale.
                            pending = new Parked(parked.decision(), parked.id(), parked.castCosts(), parked.preview());
                            notifyAll();
                        }
                    }
                }
            } catch (RuntimeException | Error error) {
                submission.result().complete("Forge could not complete declaration payment.");
                throw error;
            }
            if (reason == null) {
                submission.result().complete(null);
                return submission.picks();
            }
            submission.result().complete(reason);
        }
    }

    synchronized void finish() {
        finished = true;
        pending = null;
        notifyAll();
    }

    /** Server: wait until a decision is parked or the game is over. */
    synchronized Decision await(long timeoutMillis) throws InterruptedException {
        Parked parked = awaitParked(timeoutMillis);
        return parked == null ? null : parked.decision();
    }

    /** Server: wait until a decision is parked or the game is over; the decision with its number. */
    synchronized Parked awaitParked(long timeoutMillis) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMillis;
        while (pending == null && !finished) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) {
                break;
            }
            wait(left);
        }
        return parked();
    }

    synchronized Decision pending() {
        return pending == null ? null : pending.decision();
    }

    synchronized Parked parked() {
        return pending;
    }

    synchronized boolean isFinished() {
        return finished;
    }

    /** Who gave the last answer ("agent" unless the client named itself, such as "model"), and how sure it was. */
    synchronized String by() {
        return by;
    }

    synchronized Double confidence() {
        return confidence;
    }

    /** Server: hand the parked decision to Forge's AI, noting who chose to (the agent, or a model that agreed). */
    void defer(String by, Double confidence) throws InterruptedException {
        Parked parked = parked();
        if (parked != null) {
            answerIf(parked.id(), DEFER, by, confidence);
        }
    }

    /** Server: release the parked game thread with an answer from the named answerer. */
    void answer(List<Integer> answer, String by, Double confidence) throws InterruptedException {
        Parked parked = parked();
        if (parked != null) {
            answerIf(parked.id(), answer, by, confidence);
        }
    }

    /**
     * Server: answer (a list of option numbers, or DEFER) only the decision numbered id, checked and claimed in one
     * step: an answer meant for a decision that has moved on, or a second answer to one, is refused and never reaches
     * the next decision.
     */
    @SuppressWarnings("unchecked")
    void answerIf(long id, Object answer, String by, Double confidence) throws InterruptedException {
        Object budget = AITimeoutTracker.arm(System.nanoTime() + 2_500_000_000L, true);
        try {
            List<Integer> picks = answer == DEFER ? null : (List<Integer>) answer;
            Submission submission = null;
            synchronized (captureGate) {
                synchronized (this) {
                    Parked parked = require(id);
                    if (picks != null) {
                        refuse(parked.decision().check(picks));
                        if (parked.preview() != null && parked.decision().ahead() == null) {
                            refuse(SeededRandom.isolated(() -> parked.preview().problem(picks)));
                            submission = new Submission(picks, new CompletableFuture<>());
                        }
                    }
                    claim(by, confidence);
                }
            }
            if (submission == null) {
                answers.put(answer);
            } else {
                answers.put(submission);
                refuse(submission.result().join());
            }
        } finally {
            AITimeoutTracker.disarm(budget);
        }
    }

    private Parked require(long id) {
        if (captureGate.closed || pending == null || pending.id() != id) {
            throw new IllegalStateException("that decision has passed");
        }
        return pending;
    }

    private static void refuse(String problem) {
        if (problem != null) {
            throw new IllegalArgumentException(problem);
        }
    }

    private void claim(String by, Double confidence) {
        this.by = by;
        this.confidence = confidence;
        pending = null;
    }

    Map<String, Object> whatIf(long id, List<Integer> picks, long searchNanos, long forecastNanos) {
        Object budget = AITimeoutTracker.arm(System.nanoTime() + 2_500_000_000L, true);
        try {
            DraftPreview.Captured work;
            Parked parked;
            synchronized (captureGate) {
                synchronized (this) {
                    parked = require(id);
                    if (parked.preview() == null) {
                        throw new IllegalArgumentException("No preview is available for this decision");
                    }
                    Map<String, Object> cached = previews.get(picks);
                    if (cached != null && forecastNanos == 2_500_000_000L) {
                        return cached;
                    }
                    work = SeededRandom.isolated(() -> parked.preview().capture(picks, searchNanos));
                }
            }
            Map<String, Object> result = SeededRandom.isolated(() -> work.inspect(forecastNanos));
            synchronized (this) {
                if (require(id) != parked) {
                    throw new IllegalStateException("that preview has passed");
                }
                if (!Boolean.TRUE.equals(result.get("limited"))) {
                    if (previews.size() == 32) {
                        previews.remove(previews.keySet().iterator().next());
                    }
                    previews.put(List.copyOf(picks), result);
                }
                return result;
            }
        } finally {
            AITimeoutTracker.disarm(budget);
        }
    }

    /** Server: release the parked game thread with an answer, or with an Interrupt. */
    void resume(Object answer) throws InterruptedException {
        synchronized (this) {
            pending = null;
        }
        answers.put(answer);
    }
}
