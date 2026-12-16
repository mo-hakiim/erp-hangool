import { useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { useI18n } from "@/i18n";
import { passwordStrongEnough } from "@/lib/format";
import { Alert, Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/blocks";
import { callAdmin } from "./StaffPage";

/** Owner shortcut: creates a client account (sign-in + client record) in one small form,
 *  the same way Staff & Roles > Invite does with the "Client" role. */
export function NewClientModal({ onClose, onCreated }: { onClose: () => void; onCreated: (client: { id: string; name: string }) => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ name: "", email: "", phone: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  // 12 characters, letters + digits, no look-alike characters (easy to read out over the phone).
  const generate = () => {
    const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    let p = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => a[b % a.length]).join("");
    if (!/\d/.test(p)) p = p.slice(0, 11) + "7";
    setF((x) => ({ ...x, password: p }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!passwordStrongEnough(f.password)) return setError(t.auth.passwordWeak);
    setBusy(true);
    setError(null);
    const res = await callAdmin({
      action: "create", email: f.email.trim(), full_name: f.name.trim(), phone: f.phone.trim(), roles: ["client"],
      password: f.password, new_client: true, redirect_to: `${window.location.origin}/reset-password`,
    });
    if (res.error || !res.user_id) { setBusy(false); return setError(res.error === "__missing__" ? t.staff.functionMissing : res.error ?? t.app.errorTitle); }
    const { data, error: qErr } = await supabase.from("clients").select("id, name").eq("user_id", res.user_id).maybeSingle();
    setBusy(false);
    if (qErr || !data) return setError(qErr?.message ?? t.app.errorTitle);
    onCreated(data as { id: string; name: string });
  }

  return (
    <Modal open onClose={onClose} title={t.projects.newClientTitle}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="new-client-form" loading={busy}>{t.common.create}</Button></>}>
      <form id="new-client-form" onSubmit={submit} className="grid gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        <p className="text-sm text-neutral-600">{t.projects.newClientHint}</p>
        <Field label={t.staff.fullName} htmlFor="nc-name"><Input id="nc-name" required autoFocus value={f.name} onChange={set("name")} /></Field>
        <Field label={t.common.email} htmlFor="nc-email"><Input id="nc-email" type="email" required value={f.email} onChange={set("email")} /></Field>
        <Field label={t.common.phone} htmlFor="nc-phone"><Input id="nc-phone" type="tel" value={f.phone} onChange={set("phone")} /></Field>
        <div className="flex items-end gap-2">
          <div className="flex-1"><Field label={t.portalAdmin.tempPassword} htmlFor="nc-pw" hint={t.auth.passwordRules}>
            <Input id="nc-pw" required autoComplete="new-password" value={f.password} onChange={set("password")} className="font-mono" />
          </Field></div>
          <Button type="button" variant="secondary" className="mb-5" onClick={generate}>{t.portalAdmin.generate}</Button>
        </div>
      </form>
    </Modal>
  );
}
