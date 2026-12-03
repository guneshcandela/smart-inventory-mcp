import { Fragment } from 'react';
import { ArrowRight, Lightbulb, Table2, TriangleAlert } from 'lucide-react';
import StatBoxes from './StatBoxes';
import ItemCard from './ItemCard';

/** Renders **bold** segments and keeps line breaks. */
export function RichText({ text, className = '' }) {
  return (
    <div className={`whitespace-pre-line leading-relaxed ${className}`}>
      {String(text || '')
        .split(/(\*\*[^*]+\*\*)/g)
        .map((part, i) =>
          part.startsWith('**') && part.endsWith('**') ? (
            <strong key={i} className="font-bold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          ) : (
            <Fragment key={i}>{part}</Fragment>
          )
        )}
    </div>
  );
}

function AnswerTable({ table }) {
  if (!table || !table.columns?.length || !table.rows?.length) return null;
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {table.title ? (
        <p className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-slate-500">
          <Table2 className="h-4 w-4" /> {table.title}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              {table.columns.map((c, i) => (
                <th key={i} className={`whitespace-nowrap px-4 py-2 font-semibold ${i > 0 ? 'text-right' : ''}`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {table.rows.map((row, ri) => (
              <tr key={ri} className="hover:bg-slate-50/70">
                {table.columns.map((_, ci) => (
                  <td key={ci} className={`px-4 py-2 ${ci === 0 ? 'font-medium text-slate-800' : 'whitespace-nowrap text-right tabular-nums text-slate-700'}`}>
                    {row[ci] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * One assistant answer: summary sentence, stat boxes ("cost $10.06", "13 in stock"...), supporting points,
 * optional comparison table, item detail cards and follow-up suggestions.
 */
export default function AnswerView({ result, onFollowUp }) {
  const r = result || {};
  const basic = r.engine !== 'claude';
  const devices = r.devices || [];

  return (
    <div className="min-w-0 flex-1 space-y-3">
      {basic && (
        <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong>Basic mode</strong> — this answer comes from a simple keyword lookup, not Claude.
            {r.fallbackReason ? ` ${r.fallbackReason}.` : ''} Ask an admin to check the Claude settings on the MCP server.
          </span>
        </div>
      )}

      <div className="rounded-2xl rounded-tl-md bg-white px-4 py-3.5 shadow-sm ring-1 ring-slate-200">
        <RichText text={r.answer} className="text-[15px] text-slate-800" />
        {r.points?.length > 0 && (
          <ul className="mt-2.5 space-y-1.5">
            {r.points.map((p, i) => (
              <li key={i} className="flex gap-2 text-sm text-slate-700">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-400" />
                <RichText text={p} />
              </li>
            ))}
          </ul>
        )}
        {r.caveats ? (
          <p className="mt-2.5 flex items-start gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
            <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" /> {r.caveats}
          </p>
        ) : null}
      </div>

      <StatBoxes items={r.highlights || []} />

      <AnswerTable table={r.table} />

      {devices.length > 0 && (
        <div className="grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
          {devices.map((d) => (
            <ItemCard key={d.id || d.unitId} device={d} focus={r.focus || []} />
          ))}
        </div>
      )}

      {r.followUps?.length > 0 && onFollowUp && (
        <div className="flex flex-wrap gap-2">
          {r.followUps.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => onFollowUp(q)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-brand-700 shadow-sm ring-1 ring-brand-200 transition hover:bg-brand-50"
            >
              {q} <ArrowRight className="h-3 w-3" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
