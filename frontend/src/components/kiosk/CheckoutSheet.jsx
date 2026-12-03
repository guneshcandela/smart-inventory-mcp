import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Briefcase,
  Building2,
  CircleCheck,
  Delete,
  FlaskConical,
  Keyboard,
  LoaderCircle,
  MoreHorizontal,
  PackageMinus,
  PackagePlus,
  Presentation,
  Truck,
  User,
  Wrench,
  X,
} from 'lucide-react';

const REASON_ICON = {
  customer_order: Briefcase,
  internal_order: Building2,
  rnd_testing: FlaskConical,
  repair_rma: Wrench,
  demo_event: Presentation,
  other: MoreHorizontal,
  new_stock: Truck,
};

const KEY_ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL-', 'ZXCVBNM/.#'];

/** Touch keyboard for names, order numbers and notes (the Pi has no physical keyboard). */
function TouchKeyboard({ value, onChange, onDone, doneLabel = 'DONE' }) {
  const press = (k) => onChange(`${value}${k}`.slice(0, 80));
  return (
    <div className="shrink-0 border-t-4 border-kiosk-red bg-slate-200 p-2 pb-3">
      <div className="mx-auto flex max-w-[1000px] flex-col gap-1.5">
        {KEY_ROWS.map((row, i) => (
          <div key={row} className="flex gap-1.5">
            {row.split('').map((k) => (
              <button key={k} type="button" className="kiosk-key flex-1" onClick={() => press(k)}>
                {k}
              </button>
            ))}
            {i === KEY_ROWS.length - 1 && (
              <button type="button" className="kiosk-key flex-[1.6] bg-slate-300" onClick={() => onChange(value.slice(0, -1))} aria-label="Backspace">
                <Delete className="h-6 w-6" />
              </button>
            )}
          </div>
        ))}
        <div className="flex gap-1.5">
          <button type="button" className="kiosk-key flex-1 bg-slate-300 text-sm" onClick={() => onChange('')}>
            CLEAR
          </button>
          <button type="button" className="kiosk-key flex-[3] text-sm" onClick={() => press(' ')}>
            SPACE
          </button>
          <button type="button" disabled={!value.trim()} className="kiosk-key flex-[1.6] bg-kiosk-green text-sm text-white disabled:opacity-40" onClick={onDone}>
            {doneLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function BigChoice({ active, onClick, icon: Icon, title, detail, tone = 'default' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-[64px] select-none items-center gap-3 rounded-2xl px-3 py-2 text-left shadow-[0_3px_0_0_rgba(0,0,0,0.08)] ring-2 transition active:scale-[0.97] ${
        active
          ? 'bg-kiosk-ink text-white ring-kiosk-ink'
          : tone === 'dashed'
            ? 'border-2 border-dashed border-slate-300 bg-white/60 text-kiosk-ink ring-transparent'
            : 'bg-white text-kiosk-ink ring-transparent'
      }`}
    >
      {Icon ? <Icon className={`h-7 w-7 shrink-0 ${active ? 'text-kiosk-amber' : 'text-kiosk-red'}`} /> : null}
      <span className="min-w-0">
        <span className="line-clamp-2 block text-base font-extrabold leading-tight">{title}</span>
        {detail ? <span className={`line-clamp-1 block text-[11px] ${active ? 'text-white/70' : 'text-slate-500'}`}>{detail}</span> : null}
      </span>
    </button>
  );
}

/**
 * Take-out / return "checkout": WHO is taking it, WHAT it is for (customer order, internal order, R&D...),
 * which ORDER, then a big confirm. Replaces the paper register.
 *   mode 'out' : reason required (order number when the reason needs one)
 *   mode 'in'  : reason optional ("Skip")
 * `initial` carries the person / order from the previous take-out, so collecting several items for the same
 * order only needs the confirm tap.
 */
export default function CheckoutSheet({ mode, device, quantity, choices, initial, busy, onCancel, onConfirm }) {
  const out = mode === 'out';
  // Reasons can be limited to one direction in kioskReasons.json ("use": "out" | "in" | "both").
  const reasons = useMemo(() => {
    const all = (choices?.reasons || []).filter((r) => !r.use || r.use === 'both' || r.use === mode);
    return out ? all : [...all.filter((r) => r.use === 'in'), ...all.filter((r) => r.use !== 'in')];
  }, [choices, mode, out]);
  const people = choices?.people || [];
  const orders = choices?.orders || [];

  const [personName, setPersonName] = useState(initial?.personName || '');
  const [reasonId, setReasonId] = useState(out ? initial?.reason || '' : '');
  const [orderRef, setOrderRef] = useState(out ? initial?.orderRef || '' : '');
  const [note, setNote] = useState(out ? initial?.note || '' : '');
  const reason = reasons.find((r) => r.id === reasonId) || null;
  const purposeComplete = reason && (!reason.needsOrder || orderRef) && (!reason.needsNote || note);
  const inWord = reason?.use === 'in' ? 'restock' : 'return'; // new stock arriving vs. items coming back

  const firstStep = !personName ? 'who' : out ? (purposeComplete ? 'confirm' : 'why') : 'why';
  const [step, setStep] = useState(firstStep);
  const [typing, setTyping] = useState(null); // 'person' | 'order' | 'note'
  const [draft, setDraft] = useState('');

  const orderChoices = useMemo(() => {
    if (!reason) return orders;
    const same = orders.filter((o) => o.reason === reason.id);
    const rest = orders.filter((o) => o.reason !== reason.id);
    return [...same, ...rest].slice(0, 12);
  }, [orders, reason]);

  const startTyping = (field, value = '') => {
    setDraft(value);
    setTyping(field);
  };

  const finishTyping = () => {
    const v = draft.trim();
    if (!v) return;
    if (typing === 'person') {
      setPersonName(v);
      setStep('why');
    } else if (typing === 'order') {
      setOrderRef(v);
      setStep(reason?.needsNote && !note ? 'note' : 'confirm');
    } else if (typing === 'note') {
      setNote(v);
      setStep('confirm');
    }
    setTyping(null);
  };

  const chooseReason = (r) => {
    setReasonId(r.id);
    if (r.id !== reasonId) setOrderRef('');
    if (r.needsOrder) setStep('order');
    else if (r.needsNote) {
      setStep('note');
      startTyping('note', note);
    } else setStep('confirm');
  };

  const back = () => {
    if (typing) return setTyping(null);
    if (step === 'confirm') return setStep(reason?.needsOrder ? 'order' : reason?.needsNote ? 'note' : 'why');
    if (step === 'order' || step === 'note') return setStep('why');
    if (step === 'why') return setStep('who');
    return onCancel();
  };

  const confirm = () =>
    onConfirm({
      personName,
      reason: reason ? reason.id : '',
      orderRef: reason?.needsOrder ? orderRef : reason ? orderRef : '',
      note: reason?.needsNote ? note : '',
    });

  const ActionIcon = out ? PackageMinus : PackagePlus;
  const steps = ['who', 'why', 'confirm'];
  const stepIndex = steps.indexOf(step === 'order' || step === 'note' ? 'why' : step);
  const purposeText = reason ? [reason.label, orderRef].filter(Boolean).join(' · ') : 'No order (just returning)';

  return (
    <div className="fixed inset-0 z-50 flex animate-fade-in flex-col bg-kiosk-cream" role="dialog" aria-modal="true" aria-label={out ? 'Take out' : 'Return'}>
      <div className={`flex h-14 shrink-0 items-center gap-2 px-2 text-white ${out ? 'bg-kiosk-red' : 'bg-kiosk-green'}`}>
        <button type="button" onClick={back} className="flex h-12 items-center gap-1 rounded-2xl bg-black/20 px-3 text-sm font-bold active:scale-95">
          <ArrowLeft className="h-6 w-6" /> Back
        </button>
        <ActionIcon className="ml-1 h-6 w-6 shrink-0" />
        <p className="min-w-0 flex-1 truncate text-lg font-extrabold">
          {out ? 'Take out' : inWord === 'restock' ? 'Restock' : 'Return'} {quantity} × {device.deviceName}
        </p>
        <div className="hidden items-center gap-1.5 min-[700px]:flex">
          {steps.map((s, i) => (
            <span key={s} className={`h-2.5 w-2.5 rounded-full ${i <= stepIndex ? 'bg-white' : 'bg-white/35'}`} />
          ))}
        </div>
        <button type="button" onClick={onCancel} className="flex h-12 w-12 items-center justify-center rounded-2xl bg-black/20 active:scale-95" aria-label="Cancel">
          <X className="h-6 w-6" />
        </button>
      </div>

      {typing ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 p-3">
            <p className="text-sm font-black uppercase tracking-wider text-slate-500">
              {typing === 'person' ? 'Your name' : typing === 'order' ? reason?.orderLabel || 'Order' : 'What is it for?'}
            </p>
            <div className="mt-2 flex h-14 items-center rounded-2xl border-2 border-kiosk-red bg-white px-4 text-2xl font-black text-kiosk-ink">
              {draft || <span className="text-lg font-semibold text-slate-300">Type on the keyboard below</span>}
              <span className="ml-0.5 h-7 w-0.5 animate-pulse bg-kiosk-red" />
            </div>
          </div>
          <TouchKeyboard value={draft} onChange={setDraft} onDone={finishTyping} doneLabel={typing === 'note' ? 'NEXT' : 'DONE'} />
        </div>
      ) : (
        <div className="scroll-touch min-h-0 flex-1 overflow-y-auto p-3">
          {step === 'who' && (
            <>
              <h2 className="mb-2 flex items-center gap-2 text-xl font-black text-kiosk-ink">
                <User className="h-6 w-6 text-kiosk-red" /> Who is {out ? 'taking' : 'returning'} this?
              </h2>
              <div className="grid grid-cols-3 gap-2 min-[1000px]:grid-cols-4">
                {people.slice(0, 15).map((p) => (
                  <BigChoice key={p} title={p} active={p === personName} onClick={() => { setPersonName(p); setStep('why'); }} />
                ))}
                <BigChoice icon={Keyboard} title={people.length ? 'Someone else' : 'Type my name'} detail="type your name" tone="dashed" onClick={() => startTyping('person')} />
              </div>
            </>
          )}

          {step === 'why' && (
            <>
              <h2 className="mb-2 text-xl font-black text-kiosk-ink">{out ? 'What is it for?' : 'Returning from an order, or new stock? (optional)'}</h2>
              <div className="grid grid-cols-2 gap-2 min-[700px]:grid-cols-3">
                {reasons.map((r) => (
                  <BigChoice key={r.id} icon={REASON_ICON[r.id] || MoreHorizontal} title={r.label} active={r.id === reasonId} onClick={() => chooseReason(r)} />
                ))}
                {!out && (
                  <BigChoice
                    icon={CircleCheck}
                    title="Skip - just return it"
                    tone="dashed"
                    onClick={() => {
                      setReasonId('');
                      setOrderRef('');
                      setStep('confirm');
                    }}
                  />
                )}
              </div>
            </>
          )}

          {step === 'order' && reason && (
            <>
              <h2 className="mb-2 text-xl font-black text-kiosk-ink">{reason.label}: which {reason.orderLabel.toLowerCase()}?</h2>
              <div className="grid grid-cols-2 gap-2 min-[1000px]:grid-cols-3">
                {orderChoices.map((o) => (
                  <BigChoice
                    key={o.ref}
                    title={o.ref}
                    detail={o.source === 'recent' ? 'used recently' : o.detail || 'upcoming order'}
                    active={o.ref === orderRef}
                    onClick={() => {
                      setOrderRef(o.ref);
                      setStep(reason.needsNote && !note ? 'note' : 'confirm');
                    }}
                  />
                ))}
                <BigChoice icon={Keyboard} title="Type order" detail="customer, PO or project" tone="dashed" onClick={() => startTyping('order', orderRef)} />
              </div>
            </>
          )}

          {step === 'note' && (
            <div className="flex flex-col items-start gap-2">
              <h2 className="text-xl font-black text-kiosk-ink">Describe the reason</h2>
              <BigChoice icon={Keyboard} title={note || 'Tap to type'} onClick={() => startTyping('note', note)} />
            </div>
          )}

          {step === 'confirm' && (
            <div className="mx-auto flex max-w-[720px] flex-col gap-2.5">
              <div className="rounded-3xl bg-white p-4 shadow-sm">
                <p className={`text-xs font-black uppercase tracking-widest ${out ? 'text-kiosk-red' : 'text-kiosk-green'}`}>{out ? 'Taking out' : inWord === 'restock' ? 'Restocking' : 'Returning'}</p>
                <p className="mt-0.5 text-2xl font-black leading-tight text-kiosk-ink">
                  {quantity} × {device.deviceName}
                </p>
                <div className="mt-3 grid gap-1.5 text-base">
                  <button type="button" onClick={() => setStep('who')} className="flex min-h-[48px] items-center gap-3 rounded-2xl bg-kiosk-cream px-3 text-left active:scale-[0.98]">
                    <User className="h-5 w-5 shrink-0 text-kiosk-red" />
                    <span className="w-14 shrink-0 text-xs font-black uppercase tracking-wider text-slate-400">Who</span>
                    <span className="min-w-0 flex-1 truncate font-extrabold text-kiosk-ink">{personName}</span>
                    <span className="text-xs font-bold text-slate-400">change</span>
                  </button>
                  <button type="button" onClick={() => setStep('why')} className="flex min-h-[48px] items-center gap-3 rounded-2xl bg-kiosk-cream px-3 text-left active:scale-[0.98]">
                    <Briefcase className="h-5 w-5 shrink-0 text-kiosk-red" />
                    <span className="w-14 shrink-0 text-xs font-black uppercase tracking-wider text-slate-400">For</span>
                    <span className="min-w-0 flex-1 truncate font-extrabold text-kiosk-ink">{purposeText}</span>
                    <span className="text-xs font-bold text-slate-400">change</span>
                  </button>
                  {note ? <p className="truncate px-3 text-sm text-slate-500">Note: {note}</p> : null}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={confirm}
                className={`kiosk-tap flex min-h-[72px] items-center justify-center gap-2 text-2xl text-white shadow-[0_4px_0_0_rgba(0,0,0,0.25)] active:translate-y-[3px] active:shadow-none disabled:opacity-50 ${
                  out ? 'bg-kiosk-red' : 'bg-kiosk-green'
                }`}
              >
                {busy ? <LoaderCircle className="h-7 w-7 animate-spin" /> : <ActionIcon className="h-7 w-7" />}
                Confirm {out ? 'take out' : inWord}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
