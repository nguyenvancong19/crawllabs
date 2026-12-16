import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {http,HttpResponse} from "msw";
import {describe,expect,it} from "vitest";
import {META} from "@/mocks/fixtures";
import {renderApp} from "@/test/render";
import {server} from "@/test/server";
describe("CreateRunPage product sourcing",()=>{
 it("validates product, area and supplier model",async()=>{
  const user=userEvent.setup();renderApp("/runs/new");
  await user.click(await screen.findByRole("button",{name:"Tạo và bắt đầu chạy"}));
  expect(await screen.findByText("Nhập loại sản phẩm.")).toBeInTheDocument();
  expect(screen.getByText("Chọn khu vực tìm kiếm.")).toBeInTheDocument();
 });
 it("sends product criteria with an idempotency key",async()=>{
  server.use(http.get("/api/v1/meta",()=>HttpResponse.json({...META,cities:[META.cities[0]]})));
  let payload:Record<string,unknown>|undefined;let key:string|null=null;
  server.use(http.post("/api/v1/runs",async({request})=>{
   payload=await request.json() as Record<string,unknown>;key=request.headers.get("idempotency-key");
   return HttpResponse.json({detail:"Đã nhận nhu cầu thử nghiệm"},{status:422});
  }));
  const user=userEvent.setup();renderApp("/runs/new");
  await user.type(await screen.findByLabelText("Loại sản phẩm"),"Đèn LED");
  await user.type(screen.getByLabelText("Tên sản phẩm để tìm kiếm (tiếng Trung hoặc tiếng Anh)"),"LED灯");
  await user.type(screen.getByLabelText("Mô tả chi tiết yêu cầu"),"Vỏ nhôm, 1000 chiếc");
  await user.click(screen.getByRole("checkbox",{name:"Nhà máy OEM/ODM"}));
  await user.click(screen.getByRole("button",{name:"Tạo và bắt đầu chạy"}));
  await waitFor(()=>expect(payload).toBeDefined());
  expect(payload?.sourcing).toEqual({product_type:"Đèn LED",product_terms:["LED灯"],description:"Vỏ nhôm, 1000 chiếc"});
  expect(payload?.brand_keys).toEqual([]);
  expect(payload?.supplier_types).toEqual(["oem"]);
  expect(payload?.query_packs).toEqual([]);
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
 });
});
