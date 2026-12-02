package deckmaster.engine;

import java.util.List;
import java.util.Map;

/** Live checks for a parked decision, with an optional detached forecast. */
interface DraftPreview {
    /** Check rules and costs and capture any forecast input while the source is parked. */
    Captured capture(List<Integer> picks, long searchNanos);

    /** Why a submitted answer cannot be committed on the parked live position. */
    String problem(List<Integer> picks);

    /** Run on the game thread before the accepted decision is recorded. */
    String pay(List<Integer> picks);

    interface Captured {
        /** Return the captured checks, with an outcome when the detached simulation can verify one. */
        Map<String, Object> inspect(long forecastNanos);
    }
}
