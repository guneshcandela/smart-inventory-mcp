import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Monitor, Plug, Smartphone, Terminal, TriangleAlert, Wrench } from 'lucide-react';
import { getMcpUrl, isHttps, listMcpTools } from '../../api/mcpClient';

function CopyField({ value, label }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked (plain HTTP) - user can select the text */
    }
  };
  return (
    <div className="mt-2">
      {label && <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>}
      <div className="flex items-stretch overflow-hidden rounded-xl border border-slate-200 bg-slate-900">
        <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre px-3 py-2.5 font-mono text-xs text-slate-100">{value}</pre>
        <button type="button" onClick={copy} className="flex shrink-0 items-center gap-1 border-l border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800">
          {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

function Step({ n, icon: Icon, title, children }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">{n}</span>
        <Icon className="h-5 w-5 text-brand-600" />
        <h2 className="text-base font-bold text-slate-900">{title}</h2>
      </div>
      <div className="mt-3 space-y-2 text-sm text-slate-600">{children}</div>
    </section>
  );
}

/** ENGINEER PORTAL · Connect Claude: how to add this MCP server as a connector in Claude (web, desktop, mobile, Code). */
export default function ConnectClaude({ health }) {
  // MCP_PUBLIC_URL (mcp-server/.env) = the HTTPS tunnel address Claude should use; else the address this browser uses.
  const base = (health?.data?.publicUrl || getMcpUrl()).replace(/\/+$/, '');
  const endpoint = `${base}/mcp`;
  const [tools, setTools] = useState([]);

  useEffect(() => {
    listMcpTools()
      .then((d) => setTools(d.tools || []))
      .catch(() => setTools([]));
  }, []);

  const desktopJson = JSON.stringify(
    {
      mcpServers: {
        'smart-inventory': {
          command: 'npx',
          args: ['-y', 'mcp-remote', endpoint, '--header', 'Authorization:${AUTH_HEADER}'],
          env: { AUTH_HEADER: 'Bearer <MCP_API_TOKEN>' },
        },
      },
    },
    null,
    2
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-6 sm:px-6">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-extrabold text-slate-900">
            <Plug className="h-5 w-5 text-brand-600" /> Use the inventory inside Claude
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            The same read-only MCP server that powers this portal can be added to Claude as a connector, so you can ask about stock from
            Claude on the web, the desktop app or your phone.
          </p>
        </div>

        {!isHttps(base) && (
          <div className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              This browser reaches the MCP server over plain HTTP (<span className="font-mono">{base}</span>). Claude connects from the internet, so
              use the <strong>HTTPS tunnel URL</strong> (Cloudflare Tunnel or Tailscale Funnel) below instead - see the README, section 4.
            </span>
          </div>
        )}

        <Step n={1} icon={KeyRound} title="Get the connector URL and token">
          <p>Connector URL (Streamable HTTP):</p>
          <CopyField value={endpoint} />
          <p>
            The access token is the <span className="font-mono">MCP_API_TOKEN</span> in <span className="font-mono">mcp-server/.env</span>. Ask an
            admin for it - it is never shown in this portal.
          </p>
        </Step>

        <Step n={2} icon={Monitor} title="Claude on the web, desktop and mobile">
          <ol className="list-decimal space-y-1 pl-5">
            <li>
              Open <strong>Settings → Connectors → Add custom connector</strong> (Team/Enterprise: an Owner adds it under Organization settings →
              Connectors).
            </li>
            <li>Name it “Smart Inventory” and paste the connector URL.</li>
            <li>
              If the dialog has <strong>Request headers</strong>: header <span className="font-mono">Authorization</span>, value{' '}
              <span className="font-mono">Bearer &lt;MCP_API_TOKEN&gt;</span>.
            </li>
            <li>
              If it has no Request headers section, use the URL with the token instead (the server allows this when{' '}
              <span className="font-mono">ALLOW_QUERY_TOKEN=true</span>):
              <CopyField value={`${endpoint}?token=<MCP_API_TOKEN>`} />
            </li>
          </ol>
          <p className="flex items-center gap-1.5 pt-1 text-xs text-slate-500">
            <Smartphone className="h-4 w-4" /> Connectors added on the web also appear in the Claude mobile and desktop apps.
          </p>
        </Step>

        <Step n={3} icon={Terminal} title="Claude Code and Claude Desktop (local config)">
          <CopyField label="Claude Code" value={`claude mcp add --transport http smart-inventory ${endpoint} --header "Authorization: Bearer <MCP_API_TOKEN>"`} />
          <CopyField label="claude_desktop_config.json" value={desktopJson} />
        </Step>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Wrench className="h-5 w-5 text-brand-600" /> Tools Claude gets (all read-only)
          </h2>
          {tools.length ? (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {tools.map((t) => (
                <li key={t.name} className="rounded-xl bg-slate-50 p-3">
                  <p className="font-mono text-xs font-bold text-brand-700">{t.name}</p>
                  <p className="mt-0.5 line-clamp-3 text-xs text-slate-600">{t.description}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-500">Tool list unavailable - check the MCP server status (top right).</p>
          )}
          <p className="mt-3 text-xs text-slate-500">
            Try: “What does an AX200 radio cost?”, “What do we need to order?”, “Value of all attenuators in rupees”.
          </p>
        </section>
      </div>
    </div>
  );
}
