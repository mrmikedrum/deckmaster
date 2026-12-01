package deckmaster.engine;

import java.util.List;
import java.util.Map;

/** An optional service on a parked decision. The channel keeps the game parked throughout its call. */
interface DraftPreview {
    /** Why a submitted answer cannot be committed. */
    String problem(List<Integer> picks);

    /** What the editor may add and what Forge projects from this answer. */
    Map<String, Object> inspect(List<Integer> picks);
}
