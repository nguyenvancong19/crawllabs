import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SafeExternalLink } from "@/components/common/SafeExternalLink";

describe("SafeExternalLink", () => {
  it("renders http(s) URLs as new-tab links with safe rel", () => {
    render(<SafeExternalLink href="https://supplier.cn/contact" />);

    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link).toHaveAccessibleName(/mở trong tab mới/);
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "not a url", null])("never links %s", (href) => {
    render(<SafeExternalLink href={href}>nhãn</SafeExternalLink>);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
