import { TableLayout, Virtualizer } from "react-aria-components/Virtualizer";
import { Table, type TableProps } from "@/components/base/table/table";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";

const layoutOptions = { headingHeight: 36, rowHeight: 48 };

/** The table itself is the scroll viewport used by React Aria for focus and layout. */
export function VirtualizedTable({ className, ...props }: Omit<TableProps, "size" | "containerClassName" | "onScroll">) {
  const { progress, onScroll } = useScrollFade();
  return (
    <div className="relative min-w-0">
      <Virtualizer layout={TableLayout} layoutOptions={layoutOptions}>
        <Table {...props} size="sm" containerClassName="overflow-visible"
          className={cx("bui-table-virtualized overflow-auto", className)} onScroll={onScroll} />
      </Virtualizer>
      <ScrollFade progress={progress} className="top-9" />
    </div>
  );
}

export function TableText({ children }: { children: string }) {
  return <span className="line-clamp-2 wrap-anywhere" title={children}>{children}</span>;
}
