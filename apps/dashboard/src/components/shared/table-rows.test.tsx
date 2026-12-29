import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TableCell } from "@orbitid/ui";
import { RuledTable } from "../../pages/_config/ui/data";
import { DataTable, useDataTable, type DataTableColumn } from "./data-table";
import { VIRTUAL_THRESHOLD } from "./table-rows";

const rows = Array.from({ length: 1000 }, (_, index) => ({ id: String(index) }));
const small = rows.slice(0, VIRTUAL_THRESHOLD);
const columns: DataTableColumn<(typeof rows)[number]>[] = [
  { id: "name", header: "Key", cell: ({ row }) => <span>Key {row.id}</span> },
  { id: "detail", header: "Detail", cell: ({ row }) => <span>Detail {row.id}</span> },
  { id: "actions", header: "Actions", cell: ({ row }) => <button>Revoke {row.id}</button> },
];
const ruledColumns: typeof columns = [
  { id: "name", header: "Key", cell: ({ row }) => <TableCell>Key {row.id}</TableCell> },
  {
    id: "detail", header: "Detail", meta: { headerClassName: "hidden md:table-cell" },
    cell: ({ row }) => <TableCell className="hidden text-xs md:table-cell">Detail {row.id}</TableCell>,
  },
  { id: "actions", header: "Actions", cell: ({ row }) => <TableCell><button>Revoke {row.id}</button></TableCell> },
];

function Example({ ruled, large }: { ruled: boolean; large: boolean }) {
  const table = useDataTable({
    columns: ruled ? ruledColumns : columns,
    rows: large ? rows : small,
    rowKey: (row) => row.id,
  });
  return ruled ? <RuledTable table={table} virtualize /> : <DataTable table={table} virtualize />;
}

describe.each([true, false])("virtual tables (ruled=%s)", (ruled) => {
  it.each([false, true])("keeps normal lists complete, then windows measured rows (stacked=%s)", async (stacked) => {
    const height = stacked ? 180 : 40;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
    const matchMedia = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query), matches: stacked && query.includes("639px"),
    }));
    try {
      const { container, rerender } = render(<Example ruled={ruled} large={false} />);
      expect(container.querySelectorAll(stacked ? "li" : "tbody tr")).toHaveLength(small.length);
      expect(screen.getByText(`Key ${small.length - 1}`)).toBeTruthy();
      expect(container.querySelector("[data-index], [aria-rowcount], [aria-setsize]")).toBeNull();

      rerender(<Example ruled={ruled} large />);
      expect(container.querySelectorAll("[data-index]").length).toBeLessThan(50);
      expect(screen.queryByText("Key 999")).toBeNull();
      if (stacked) {
        expect(container.querySelector("td, tr, table")).toBeNull();
        expect(screen.getByText("Detail 0").className).not.toContain("hidden");
        expect(screen.getByText("Key 0").closest("li")?.getAttribute("aria-setsize")).toBe("1000");
      } else {
        expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("1001");
        expect(container.querySelector("thead tr")?.getAttribute("aria-rowindex")).toBe("1");
        expect(container.querySelectorAll("tbody tr[data-index='0'] td")).toHaveLength(3);
      }

      const button = screen.getByText("Revoke 0");
      act(() => button.focus());
      vi.stubGlobal("scrollY", 500 * height);
      fireEvent.scroll(window);
      const middle = await screen.findByText("Key 500");
      const item = middle.closest(stacked ? "li" : "tr");
      expect(item?.getAttribute(stacked ? "aria-posinset" : "aria-rowindex")).toBe(stacked ? "501" : "502");
      expect(document.activeElement).toBe(button);
      expect(screen.getByText("Revoke 1")).toBeTruthy();
      act(() => button.blur());
      await waitFor(() => expect(screen.queryByText("Key 0")).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
