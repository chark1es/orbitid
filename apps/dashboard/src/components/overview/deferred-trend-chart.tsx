import { Component, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button, Skeleton } from "@orbitid/ui";
import { lazyPage, PageFallback } from "../../lib/lazy-page";
import type { TrendChart } from "./trend-chart";

type TrendProps = ComponentProps<typeof TrendChart>;
const Chart = lazyPage<TrendProps>(async () => ({ default: (await import("./trend-chart")).TrendChart }));

// Keep the rest of Overview usable if a chart chunk fails to download.
class ChartBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        Chart unavailable
        <Button size="sm" variant="ghost" onClick={() => this.setState({ failed: false })}>
          Retry
        </Button>
      </div>
    );
  }
}

/** Download the chart chunk as the plot approaches the viewport. */
export function DeferredTrendChart(props: TrendProps) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (visible || !container.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: "300px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [visible]);

  const placeholder = <Skeleton className="h-[170px] w-full" />;
  return (
    <div ref={container} className="h-[170px]">
      <PageFallback.Provider value={placeholder}>
        {visible ? (
          <ChartBoundary>
            <Chart {...props} />
          </ChartBoundary>
        ) : placeholder}
      </PageFallback.Provider>
    </div>
  );
}
