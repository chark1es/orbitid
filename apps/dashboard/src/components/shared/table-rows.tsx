import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { defaultRangeExtractor, useWindowVirtualizer, type Range } from "@tanstack/react-virtual";

// Keep complete pages and ordinary lists in the DOM for keyboard navigation and find-in-page.
export const VIRTUAL_THRESHOLD = 150;

interface RowProps {
  ref?: (node: HTMLElement | null) => void;
  "data-index"?: number;
  "aria-rowindex"?: number;
  "aria-posinset"?: number;
  "aria-setsize"?: number;
  onFocus?: () => void;
  onBlur?: () => void;
}

interface RowsProps<T> {
  rows: T[];
  stacked?: boolean;
  /** Set when some rows offer nothing to focus, so Tab can still reach the next row that does. */
  hasControls?: (row: T) => boolean;
  children: (row: T, props: RowProps) => ReactNode;
}

export function TableRows<T extends { id: string }>(props: RowsProps<T> & { virtual: boolean }) {
  if (!props.virtual) return props.rows.map((row) => props.children(row, {}));
  return <VirtualRows {...props} />;
}

function VirtualRows<T extends { id: string }>({ rows, stacked, hasControls, children }: RowsProps<T>) {
  const start = useRef<HTMLElement | null>(null);
  const anchor = useCallback((node: HTMLElement | null) => { start.current = node; }, []);
  const [margin, setMargin] = useState(0);
  const [focused, setFocused] = useState<string>();
  const focusIndex = focused === undefined ? -1 : rows.findIndex((row) => row.id === focused);

  // Both M2M sections scroll with the document. The second offset also changes
  // when the first section loads or its measured height changes.
  useLayoutEffect(() => {
    const measure = () => {
      if (start.current) setMargin(start.current.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const rangeExtractor = useCallback((range: Range) => {
    const indexes = defaultRangeExtractor(range);
    const retained = new Set(indexes);
    const retainNearest = (from: number, step: 1 | -1) => {
      let index = from;
      while (index >= 0 && index < range.count && hasControls && !hasControls(rows[index])) index += step;
      if (index >= 0 && index < range.count) retained.add(index);
    };
    // Tab and Shift+Tab from outside the table enter at its first and last control, wherever the page is scrolled.
    retainNearest(0, 1);
    retainNearest(range.count - 1, -1);
    if (hasControls && indexes.length > 0) {
      retainNearest(indexes[0] - 1, -1);
      retainNearest(indexes[indexes.length - 1] + 1, 1);
    }
    if (focusIndex >= 0) {
      // Keep the active control mounted even when the user scrolls away. Include
      // its neighbours so Tab and Shift+Tab can continue in document order.
      retained.add(focusIndex);
      retainNearest(focusIndex - 1, -1);
      retainNearest(focusIndex + 1, 1);
    }
    return [...retained].sort((a, b) => a - b);
  }, [focusIndex, hasControls, rows]);

  const virtualizer = useWindowVirtualizer<HTMLElement>({
    count: rows.length,
    getItemKey: useCallback((index: number) => rows[index].id, [rows]),
    // Close to a two-field card, so the scrollbar barely moves as real heights replace the estimate.
    estimateSize: () => stacked ? 112 : 40,
    scrollMargin: margin,
    overscan: 8,
    rangeExtractor,
    initialRect: { width: 1024, height: 768 },
    useFlushSync: false,
  });

  // Spacer rows preserve native table layout, horizontal scrolling and the
  // document's scroll height, including gaps around a retained focused row.
  const spacer = (height: number, first = false) => {
    if (!first && height <= 0) return null;
    const style = { height: Math.max(0, height), border: 0 };
    const ref = first ? anchor : undefined;
    return stacked
      ? <li aria-hidden ref={ref} style={style} />
      : <tr aria-hidden ref={ref} style={style} />;
  };

  let end = margin;
  const items = virtualizer.getVirtualItems();
  return (
    <>
      {spacer((items[0]?.start ?? margin) - margin, true)}
      {items.map((item, position) => {
        const gap = item.start - end;
        end = item.end;
        const row = rows[item.index];
        return (
          <Fragment key={row.id}>
            {position > 0 && spacer(gap)}
            {children(row, {
              ref: virtualizer.measureElement,
              "data-index": item.index,
              ...(stacked
                ? { "aria-posinset": item.index + 1, "aria-setsize": rows.length }
                : { "aria-rowindex": item.index + 2 }),
              onFocus: () => setFocused(row.id),
              onBlur: () => setFocused(undefined),
            })}
          </Fragment>
        );
      })}
      {spacer(virtualizer.getTotalSize() + margin - end)}
    </>
  );
}
