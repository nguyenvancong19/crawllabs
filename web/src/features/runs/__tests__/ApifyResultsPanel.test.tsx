import { render,screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect,it } from "vitest";
import type { QueryLogItem } from "@/api/types";
import { ApifyQueryResults } from "../results/ApifyResultsPanel";
const base:QueryLogItem={id:134,source:"apify_alibaba",query_text:"Bobbi Brown",origin:"manual",status:"ok",reason_code:null,reason_detail:null,attempts:1,result_count:0,egress:"apify",last_ran_at:null,next_attempt_at:null};
it("shows received rows and exact exclusion reason even when Longlist is zero",()=>{
 render(<ApifyQueryResults item={{...base,apify:{version:5,actor_run_id:"Run1",dataset_id:"Data1",received:1,kept:0,excluded:1,invalid:0,results:[{row:1,status:"excluded",code:"NO_BRAND",reason:"Tiêu đề thiếu brand mục tiêu.",product_url:"https://www.alibaba.com/product-detail/test.html",shop_url:"https://shop.en.alibaba.com/",title:"OEM cream",supplier_name:"Trading Company"}]}}} />);
 expect(screen.getByText(/Đã nhận 1 dòng/)).toBeInTheDocument();
 expect(screen.getByText("Tiêu đề thiếu brand mục tiêu.")).toBeInTheDocument();
 expect(screen.getByText("Trading Company")).toBeInTheDocument();
 expect(screen.getByRole("link",{name:/Shop/})).toHaveAttribute("href","https://shop.en.alibaba.com/");
});
it("reports legacy success without diagnostics instead of an empty silent log",()=>{
 render(<ApifyQueryResults item={base} />);
 expect(screen.getByRole("status")).toHaveTextContent("Chưa có bản ghi dataset v5");
});
it("can reveal all 100 normalized dataset rows rather than silently stopping at 20",async()=>{
 const results=Array.from({length:100},(_,i)=>({row:i+1,status:"kept" as const,code:"MAPPED",reason:"Chờ tổng hợp",product_url:null,shop_url:null,title:`Product ${i+1}`,supplier_name:`Supplier ${i+1}`}));
 render(<ApifyQueryResults item={{...base,apify:{version:5,actor_run_id:"Run1",dataset_id:"Data1",received:100,kept:100,excluded:0,invalid:0,results}}} />);
 const user=userEvent.setup();
 for(let i=0;i<4;i++)await user.click(screen.getByRole("button",{name:/Xem thêm kết quả/}));
 expect(screen.getByText("Supplier 100")).toBeInTheDocument();
 expect(screen.queryByRole("button",{name:/Xem thêm kết quả/})).not.toBeInTheDocument();
});
