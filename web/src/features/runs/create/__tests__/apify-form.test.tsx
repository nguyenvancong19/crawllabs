import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { META } from "@/mocks/fixtures";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";
import { defaultValues, toRunCreate, createRunSchema } from "../create-run-schema";
const meta = {...META, sources:[...META.sources, {key:"apify_1688_wholesale", label:"Apify Wholesale",enabled:true,requires_account:true}]};
it("reveals only selected provider options", async () => {
  server.use(http.get("/api/v1/meta",()=>HttpResponse.json(meta)));
  const user=userEvent.setup();renderApp("/runs/new");
  await screen.findByRole("checkbox",{name:/Apify Wholesale/});
  expect(screen.queryByLabelText(/Wholesale · URL/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox",{name:/Apify Wholesale/}));
  expect(screen.getByLabelText(/Wholesale · URL/)).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox",{name:/^Baidu/}));
  expect(screen.queryByLabelText("Baidu: URL tối đa / truy vấn SERP")).not.toBeInTheDocument();
});
it("validates wholesale inputs and drops options when deselected",()=>{
  const values={...defaultValues(meta),product_type:"Đèn LED",city_key:"guangzhou",supplier_types:["wholesaler"],sources:["apify_1688_wholesale"]};
  expect(createRunSchema.safeParse(values).success).toBe(false);
  values.apify_product_urls="https://detail.1688.com/offer/123.html";
  expect(createRunSchema.safeParse(values).success).toBe(true);
  expect(toRunCreate(values,meta).criteria).toMatchObject({apify:{product_urls:[values.apify_product_urls]}});
  expect(toRunCreate({...values,sources:["baidu"]},meta).criteria).toEqual({});
});
