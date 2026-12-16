import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { ConfigForm } from "../ConfigForm";

describe("Vietnamese configuration form", () => {
  it("edits a boolean at its original YAML path", async () => {
    const onChange = vi.fn();
    render(<ConfigForm body={{ enabled: false }} readOnly={false} onChange={onChange} />);
    await userEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledWith(["enabled"], true);
  });
  it("commits numeric edits as numbers and leaves empty input unchanged", () => {
    const onChange = vi.fn();
    render(<ConfigForm body={{ depth: 100 }} readOnly={false} onChange={onChange} />);
    const input = screen.getByLabelText("Độ sâu kết quả tìm kiếm");
    fireEvent.change(input, { target: { value: "200" } }); fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(["depth"], 200);
    onChange.mockClear(); fireEvent.change(input, { target: { value: "" } }); fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("preserves a string value that resembles a number", () => {
    const onChange = vi.fn();
    render(<ConfigForm body={{ region_code: "4401" }} readOnly={false} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Mã khu vực"), { target: { value: "0012" } });
    expect(onChange).toHaveBeenCalledWith(["region_code"], "0012");
  });
  it("does not offer mutation controls to read-only users", () => {
    render(<ConfigForm body={{ enabled: true, exclude_domains: ["example.com"] }} readOnly onChange={vi.fn()} />);
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Thêm mục" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Tên miền bỏ qua · 1")).toHaveAttribute("readonly");
  });
});
