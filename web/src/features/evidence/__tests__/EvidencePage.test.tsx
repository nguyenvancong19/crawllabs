import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

describe("EvidencePage", () => {
  it("shows the screenshot when one exists", async () => {
    renderApp("/evidence/700");
    expect(await screen.findByRole("img", { name: /Ảnh chụp trang/ })).toHaveAttribute("src", expect.stringMatching(/^data:image\/svg\+xml/));
    const [original] = screen.getAllByRole("link", { name: /supplier0\.example\.cn\/about/ });
    expect(original).toHaveAttribute("rel", "noopener noreferrer nofollow");
  });

  it("falls back to extracted text without a screenshot and renders HTML in an empty sandbox", async () => {
    const user = userEvent.setup();
    renderApp("/evidence/701");

    expect(await screen.findByText(/主营：雅诗兰黛、兰蔻/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "HTML (an toàn)" }));

    const frame = await screen.findByTitle("Bản HTML đã lưu (đã chặn script)");
    expect(frame).toHaveAttribute("sandbox", "");
    expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
  });
});
