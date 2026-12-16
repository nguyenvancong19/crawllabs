import {existsSync, readFileSync, writeFileSync, mkdirSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {fileURLToPath} from "node:url";
import {join} from "node:path";

const root=fileURLToPath(new URL("../",import.meta.url));
const envPath=join(root,".env");
if(existsSync(envPath)){
  console.log("Đã có .env của SourcingHub. Giữ cấu hình hiện tại.");
} else {
  const template=readFileSync(join(root,".env.example"),"utf8")
    .replace(/^JWT_SECRET=.*$/m,"JWT_SECRET="+randomBytes(48).toString("base64url"))
    .replace(/^SECRETS_KEK=.*$/m,"SECRETS_KEK="+randomBytes(32).toString("base64"))
    .replace(/^EVIDENCE_LINK_SECRET=.*$/m,"EVIDENCE_LINK_SECRET="+randomBytes(48).toString("base64url"));
  writeFileSync(envPath,template,{mode:0o600,flag:"wx"});
  console.log("Đã tạo .env và các khóa riêng cho dự án SourcingHub.");
}
mkdirSync(join(root,"data"),{recursive:true});
console.log("Tiếp tục chạy pnpm infra:up, pnpm db:migrate, tạo admin rồi pnpm dev.");
