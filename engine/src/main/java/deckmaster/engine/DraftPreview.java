package deckmaster.engine;

import java.util.List;
import java.util.Map;

/** An optional service on a parked decision. Capture a private work copy while the channel keeps the source parked. */
interface DraftPreview {
    Captured capture();

    /** Why a submitted answer cannot be committed on the parked live position. */
    String problem(List<Integer> picks);

    interface Captured {
        /** What the editor may add and what Forge projects from this answer. */
        Map<String, Object> inspect(List<Integer> picks, long searchNanos, long forecastNanos);
    }
}
