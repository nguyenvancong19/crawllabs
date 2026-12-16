import { zodResolver } from "@hookform/resolvers/zod";
import { KeyRoundIcon, UserPlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Controller, useForm, type FieldError } from "react-hook-form";
import { toast } from "sonner";

import { ApiError } from "@/api/problem";
import type { Role, UserOut } from "@/api/types";
import { useAuth } from "@/auth/auth-context";
import { errorMessage } from "@/components/common/errors";
import { PageHeader } from "@/components/common/PageHeader";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";

import { createUserSchema, resetPasswordSchema, type CreateUserValues, type ResetPasswordValues } from "./schemas";
import { useCreateUser, usePatchUser, useUsers } from "./useSettings";

const ROLES: Array<{ value: Role; label: string }> = [
  { value: "admin", label: "Quản trị" }, { value: "operator", label: "Người dùng" }, { value: "viewer", label: "Xem" },
];

export function UsersPage() {
  const users = useUsers();
  return (
    <div className="space-y-6">
      <PageHeader title="Người dùng" description="Quản lý quyền truy cập và trạng thái tài khoản." actions={<CreateUserDialog />} />
      {users.isPending ? <LoadingRows /> : users.isError ? (
        <ErrorState message={users.error.message} onRetry={() => void users.refetch()} />
      ) : <UsersTable users={users.data} />}
    </div>
  );
}

function UsersTable({ users }: { users: UserOut[] }) {
  const { user: me } = useAuth();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const matches = users.filter(u => u.email.toLowerCase().includes(search.trim().toLowerCase()));
  const size = 15;
  const patch = usePatchUser();
  const update = (u: UserOut, change: { role?: Role; is_active?: boolean }, message: string) =>
    patch.mutate({ id: u.id, patch: change }, { onSuccess: () => toast.success(message), onError: (error) => toast.error(errorMessage(error)) });

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input type="search" className="max-w-sm" aria-label="Tìm theo email" placeholder="Tìm theo email"
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        <span role="status" className="text-sm text-muted-foreground">{matches.length} tài khoản</span>
      </div>
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Danh sách người dùng</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Email</TableHead><TableHead scope="col">Vai trò</TableHead>
            <TableHead scope="col">Xác minh email</TableHead><TableHead scope="col">Nhiệm vụ</TableHead>
            <TableHead scope="col">Hoạt động</TableHead><TableHead scope="col">Tạo ngày</TableHead>
            <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!matches.length && <TableRow><TableCell colSpan={7} className="py-8 text-center">Không tìm thấy tài khoản.</TableCell></TableRow>}
          {matches.slice(page * size, (page + 1) * size).map((u) => {
            const self = u.id === me?.id;
            return (
              <TableRow key={u.id}>
                <TableCell className="font-medium">{u.email}{self && <span className="ml-2 text-xs text-muted-foreground">(bạn)</span>}</TableCell>
                <TableCell>
                  <Select value={u.role} disabled={self || patch.isPending} onValueChange={(role) => update(u, { role: role as Role }, `Đã đổi vai trò của ${u.email}`)}>
                    <SelectTrigger size="sm" className="w-32" aria-label={`Vai trò của ${u.email}`}><SelectValue /></SelectTrigger>
                    <SelectContent>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
                  </Select>
                </TableCell>
                <TableCell>{u.email_verified == null ? "—" : u.email_verified ? "Đã xác minh" : "Chờ xác minh"}</TableCell>
                <TableCell>{u.run_counts ? Object.values(u.run_counts).reduce((a, b) => a + b, 0) : "—"}</TableCell>
                <TableCell>
                  <Switch checked={u.is_active} disabled={self || patch.isPending} aria-label={`Kích hoạt tài khoản ${u.email}`}
                    onCheckedChange={(on) => update(u, { is_active: on }, on ? `Đã mở khóa ${u.email}` : `Đã khóa ${u.email}`)} />
                </TableCell>
                <TableCell className="tabular">{formatDate(u.created_at)}</TableCell>
                <TableCell className="text-right"><ResetPasswordDialog user={u} /></TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
    {matches.length > size && <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
      <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Trước</Button>
      Trang {page + 1} / {Math.ceil(matches.length / size)}
      <Button variant="outline" disabled={(page + 1) * size >= matches.length} onClick={() => setPage(page + 1)}>Sau</Button>
    </nav>}
    </section>
  );
}

function FormField({ id, label, error, children }: { id: string; label: string; error?: FieldError; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error && <p id={`${id}-error`} className="text-sm text-destructive">{error.message}</p>}
    </div>
  );
}

function CreateUserDialog() {
  const [open, setOpen] = useState(false);
  const create = useCreateUser();
  const { register, control, handleSubmit, reset, setError, formState: { errors } } = useForm<CreateUserValues>({
    resolver: zodResolver(createUserSchema), defaultValues: { email: "", role: "viewer", password: "" },
  });
  const close = (next: boolean) => { setOpen(next); if (!next) reset(); };
  const submit = handleSubmit((values) =>
    create.mutate(values, {
      onSuccess: (user) => { toast.success(`Đã tạo ${user.email}`); close(false); },
      onError: (error) => {
        if (error instanceof ApiError && error.fieldErrors.email) setError("email", { message: error.fieldErrors.email });
        else toast.error(errorMessage(error));
      },
    }));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild><Button><UserPlusIcon aria-hidden /> Thêm người dùng</Button></DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader><DialogTitle>Thêm người dùng</DialogTitle><DialogDescription>Gửi mật khẩu cho người dùng qua kênh riêng.</DialogDescription></DialogHeader>
          <FormField id="new-email" label="Email" error={errors.email}>
            <Input id="new-email" type="email" autoComplete="off" aria-invalid={!!errors.email} aria-describedby={errors.email ? "new-email-error" : undefined} {...register("email")} />
          </FormField>
          <FormField id="new-role" label="Vai trò">
            <Controller control={control} name="role" render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="new-role" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
              </Select>
            )} />
          </FormField>
          <FormField id="new-password" label="Mật khẩu (≥ 12 ký tự)" error={errors.password}>
            <Input id="new-password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} aria-describedby={errors.password ? "new-password-error" : undefined} {...register("password")} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>Hủy</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending && <Spinner />} Tạo</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({ user }: { user: UserOut }) {
  const [open, setOpen] = useState(false);
  const patch = usePatchUser();
  const { register, handleSubmit, reset, formState: { errors } } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema), defaultValues: { password: "", confirm: "" },
  });
  const close = (next: boolean) => { setOpen(next); if (!next) reset(); };
  const submit = handleSubmit(({ password }) =>
    patch.mutate({ id: user.id, patch: { password } }, {
      onSuccess: () => { toast.success(`Đã đặt lại mật khẩu cho ${user.email}`); close(false); },
      onError: (error) => toast.error(errorMessage(error)),
    }));
  const id = `pw-${user.id}`;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild><Button variant="ghost" size="sm"><KeyRoundIcon aria-hidden /> Đặt lại mật khẩu</Button></DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader><DialogTitle>Đặt lại mật khẩu</DialogTitle><DialogDescription>{user.email}</DialogDescription></DialogHeader>
          <FormField id={id} label="Mật khẩu mới (≥ 12 ký tự)" error={errors.password}>
            <Input id={id} type="password" autoComplete="new-password" aria-invalid={!!errors.password} aria-describedby={errors.password ? `${id}-error` : undefined} {...register("password")} />
          </FormField>
          <FormField id={`${id}-c`} label="Nhập lại" error={errors.confirm}>
            <Input id={`${id}-c`} type="password" autoComplete="new-password" aria-invalid={!!errors.confirm} aria-describedby={errors.confirm ? `${id}-c-error` : undefined} {...register("confirm")} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>Hủy</Button>
            <Button type="submit" disabled={patch.isPending}>{patch.isPending && <Spinner />} Lưu</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
