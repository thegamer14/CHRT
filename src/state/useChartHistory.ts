import { useCallback, useRef, useState } from "react";
import type { Chart } from "../core/types";

const HISTORY_LIMIT = 150;

export function useChartHistory(initial: Chart) {
  const chartRef = useRef<Chart>(initial);
  const undoStack = useRef<Chart[]>([]);
  const redoStack = useRef<Chart[]>([]);
  const [revision, setRevision] = useState(0);

  const sync = useCallback(() => setRevision((value) => value + 1), []);

  const pushUndo = useCallback(() => {
    undoStack.current.push(structuredClone(chartRef.current));
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    sync();
  }, [sync]);

  const commit = useCallback(
    (mutate: (chart: Chart) => void) => {
      pushUndo();
      mutate(chartRef.current);
      sync();
    },
    [pushUndo, sync],
  );

  const touch = useCallback(() => sync(), [sync]);

  const undo = useCallback(() => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(structuredClone(chartRef.current));
    chartRef.current = previous;
    sync();
  }, [sync]);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(structuredClone(chartRef.current));
    chartRef.current = next;
    sync();
  }, [sync]);

  const replace = useCallback(
    (chart: Chart, resetHistory = true) => {
      chartRef.current = chart;
      if (resetHistory) {
        undoStack.current = [];
        redoStack.current = [];
      }
      sync();
    },
    [sync],
  );

  return {
    chart: chartRef.current,
    revision,
    pushUndo,
    commit,
    touch,
    undo,
    redo,
    replace,
    canUndo: undoStack.current.length > 0,
    canRedo: redoStack.current.length > 0,
  };
}
