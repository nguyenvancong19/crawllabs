import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginPage } from "../LoginPage";
vi.mock("../auth-context",()=>({useAuth:()=>({login:vi.fn()})}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();history.replaceState(null,"","/login");});
describe("signup and verification",()=>{
 it("sends signup then offers resend without logging in",async()=>{
  const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({message:"Kiểm tra hộp thư"}),{status:200}));
  vi.stubGlobal("fetch",fetcher);
  render(<LoginPage onSuccess={vi.fn()} />);
  fireEvent.click(screen.getByText("Đăng ký"));
  fireEvent.change(screen.getByLabelText("Email"),{target:{value:"buyer@example.test"}});
  fireEvent.change(screen.getByLabelText("Mật khẩu"),{target:{value:"a-long-password-123"}});
  fireEvent.click(screen.getByRole("button",{name:"Tạo tài khoản"}));
  await screen.findByText("Kiểm tra hộp thư");
  expect(fetcher.mock.calls[0]![0]).toBe("/api/v1/auth/register");
  expect(JSON.parse(fetcher.mock.calls[0]![1].body).email).toBe("buyer@example.test");
  expect(screen.getByRole("heading",{name:"Gửi lại email xác minh"})).toBeInTheDocument();
 });
 it("only consumes email token after explicit confirmation",async()=>{
  history.replaceState(null,"","/login#verify="+"a".repeat(43));
  const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({message:"Email đã được xác minh."}),{status:200}));
  vi.stubGlobal("fetch",fetcher);
  render(<LoginPage onSuccess={vi.fn()} />);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"Xác minh email"}));
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));
  expect(fetcher.mock.calls[0]![0]).toBe("/api/v1/auth/verify-email");
  await screen.findByRole("heading",{name:"Đăng nhập"});
  expect(location.hash).toBe("");
 });
});
