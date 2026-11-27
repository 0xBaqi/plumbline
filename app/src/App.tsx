import { useCallback, useEffect, useMemo, useState } from "react";
import { AnchorProvider, type Program } from "@coral-xyz/anchor";
import { useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton, useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey } from "@solana/web3.js";
import * as E from "./escrow";
import * as B from "./backend";
import Landing, { DEMO_JOB, HowItWorks } from "./Landing";

// ---- tiny hash router ------------------------------------------------------
function useRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash.replace(/^#\/?/, "").split("/");
}
const go = (path: string) => (window.location.hash = `/${path}`);

// ---- helpers ---------------------------------------------------------------
const short = (k: PublicKey | string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};
const explorer = (kind: "tx" | "address", v: string) =>
  `https://explorer.solana.com/${kind}/${v}?cluster=devnet`;
const fmtDate = (unix: number) => new Date(unix * 1000).toLocaleString();
const fmtDuration = (s: number) => {
  if (s <= 0) return "now";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(" ");
};

const STATUS_TEXT: Record<E.MilestoneStatus, string> = {
  pending: "Waiting for evidence",
  submitted: "Awaiting inspection",
  approved: "Inspector approved",
  rejected: "Rejected — resubmit",
  released: "Paid",
  cancelled: "Refunded to client",
};

/** Read-only wallet so anyone can view jobs without connecting. It refuses to sign. */
const READ_ONLY_WALLET = {
  publicKey: PublicKey.default,
  signTransaction: async () => {
    throw new Error("Connect a wallet to do that");
  },
  signAllTransactions: async () => {
    throw new Error("Connect a wallet to do that");
  },
} as any;

/** Program bound to the connected wallet, or a read-only one when no wallet is connected. */
function useProgram() {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  return useMemo(() => {
    const provider = new AnchorProvider(connection, wallet ?? READ_ONLY_WALLET, { commitment: "confirmed" });
    return E.getProgram(provider);
  }, [connection, wallet]);
}

function useNow() {
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

type Toast = { kind: "ok" | "err"; text: string; sig?: string } | null;

// ---- app -------------------------------------------------------------------
export default function App() {
  const route = useRoute();
  const { publicKey } = useWallet();
  const [toast, setToast] = useState<Toast>(null);

  const run = useCallback(async (label: string, fn: () => Promise<string | void>) => {
    setToast({ kind: "ok", text: `${label}…` });
    try {
      const sig = await fn();
      setToast({ kind: "ok", text: `${label} confirmed`, sig: sig || undefined });
      return true;
    } catch (e) {
      console.error(e);
      setToast({ kind: "err", text: E.errMsg(e) });
      return false;
    }
  }, []);

  return (
    <div className="shell">
      <header>
        <a className="brand" href="#/">
          <img className="logo" src="/favicon.svg" alt="" width="26" height="26" /> Plumbline
        </a>
        <nav className="header-right">
          <a className="navlink" href="#/how">How it works</a>
          {publicKey && (
            <a className="navlink hide-sm" href="#/new">
              + New job
            </a>
          )}
          <span className="pill">Devnet</span>
          <WalletMultiButton />
        </nav>
      </header>

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
          {toast.sig && (
            <a href={explorer("tx", toast.sig)} target="_blank" rel="noreferrer">
              View transaction ↗
            </a>
          )}
        </div>
      )}

      <main>
        {route[0] === "new" ? (
          <CreateJob run={run} />
        ) : route[0] === "job" && route[1] ? (
          <JobView address={route[1]} run={run} />
        ) : route[0] === "how" ? (
          <HowItWorks section={route[1]} />
        ) : (
          <Home />
        )}
      </main>

      <footer>
        <div>
          <b>Plumbline</b> · built by <a href="https://x.com/0xBaqi" target="_blank" rel="noreferrer">Baqi</a> at Baronal
          Labs, Lagos
        </div>
        <div className="foot-links">
          <a href="#/how">How it works</a>
          <a href="#/how/faq">FAQ</a>
          <a href="#/how/contact">Contact</a>
          <a href="https://github.com/0xBaqi/plumbline" target="_blank" rel="noreferrer">GitHub</a>
          <a href="https://x.com/0xBaqi" target="_blank" rel="noreferrer">X</a>
          <a href="https://t.me/baronal999" target="_blank" rel="noreferrer">Telegram</a>
        </div>
      </footer>
    </div>
  );
}

type Run = (label: string, fn: () => Promise<string | void>) => Promise<boolean>;

// ---- home: dashboard (when connected) + landing --------------------------------
type RoleTab = "all" | E.Role;

function Home() {
  const program = useProgram();
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const [jobs, setJobs] = useState<E.Job[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [lookup, setLookup] = useState("");
  const [tab, setTab] = useState<RoleTab>("all");

  useEffect(() => {
    if (!publicKey) return setJobs(null);
    E.fetchMyJobs(program, publicKey)
      .then((js) => {
        setJobs(js);
        js.forEach((j) =>
          B.loadMeta(j.address.toBase58(), j.client.toBase58())
            .then((m) => m?.title && setTitles((t) => ({ ...t, [j.address.toBase58()]: m.title })))
            .catch(() => {})
        );
      })
      .catch((e) => setErr(E.errMsg(e)));
  }, [program, publicKey]);

  const shown = jobs && publicKey ? jobs.filter((j) => tab === "all" || E.rolesOf(j, publicKey).includes(tab)) : [];
  const count = (r: RoleTab) => (jobs && publicKey ? jobs.filter((j) => r === "all" || E.rolesOf(j, publicKey).includes(r)).length : 0);
  const todo = (j: E.Job) => (publicKey ? nextAction(j, publicKey) : null);

  return (
    <>
      {publicKey && (
        <section className="dash">
          <div className="dash-head">
            <div>
              <h1 className="dash-title">Your jobs</h1>
              <p className="muted small">Every job where this wallet is the client, contractor or inspector.</p>
            </div>
            <button className="primary big" onClick={() => go("new")}>
              + Create a job
            </button>
          </div>
          <div className="tabs">
            {(["all", "client", "contractor", "inspector"] as RoleTab[]).map((r) => (
              <button key={r} className={tab === r ? "on" : ""} onClick={() => setTab(r)}>
                {r === "all" ? "All" : `As ${r}`} <span>{count(r)}</span>
              </button>
            ))}
            <form
              className="lookup"
              onSubmit={(e) => {
                e.preventDefault();
                try {
                  new PublicKey(lookup.trim());
                  go(`job/${lookup.trim()}`);
                } catch {
                  setErr("That isn't a valid job address");
                }
              }}
            >
              <input placeholder="Open a job by address" value={lookup} onChange={(e) => setLookup(e.target.value)} />
              <button>Open</button>
            </form>
          </div>
          {err && <p className="error">{err}</p>}
          {jobs === null ? (
            <p className="muted">Loading your jobs from Solana…</p>
          ) : shown.length === 0 ? (
            <div className="empty">
              <p>{jobs.length === 0 ? "No jobs for this wallet yet." : "No jobs in this view."}</p>
              <div className="row">
                <button className="primary" onClick={() => go("new")}>
                  Create your first job
                </button>
                <a className="button" href={`#/job/${DEMO_JOB}`}>
                  Look at a live job first
                </a>
              </div>
            </div>
          ) : (
            <div className="cards">
              {shown.map((j) => {
                const a = j.address.toBase58();
                const roles = E.rolesOf(j, publicKey);
                const done = j.milestones.filter((m) => m.status === "released").length;
                const next = todo(j);
                return (
                  <button key={a} className={`card ${next ? "needs" : ""}`} onClick={() => go(`job/${a}`)}>
                    <div className="card-top">
                      <span className={`badge ${j.status}`}>{j.status}</span>
                      <span className="muted">{roles.join(" · ")}</span>
                    </div>
                    <b className="card-title">{titles[a] || `Job ${short(a)}`}</b>
                    <div className="amount">{E.fromBase(j.totalAmount)} {E.unit(j)}</div>
                    <Progress job={j} />
                    <div className="muted small">
                      {done}/{j.milestones.length} milestones paid
                    </div>
                    {next && <div className="next">→ {next}</div>}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      <Landing
        onCreate={() => (publicKey ? go("new") : setVisible(true))}
        canCreate={!!publicKey}
        preview={<LiveJobPreview address={DEMO_JOB} />}
      />
    </>
  );
}

/** What this wallet should do next on a job, if anything. */
function nextAction(j: E.Job, me: PublicKey): string | null {
  const roles = E.rolesOf(j, me);
  if (j.status === "created") return roles.includes("client") ? "Fund the escrow" : null;
  if (j.status !== "active") return null;
  const cur = j.milestones.find((m) => m.status !== "released" && m.status !== "cancelled");
  if (!cur) return null;
  const n = cur.index + 1;
  if (roles.includes("contractor") && (cur.status === "pending" || cur.status === "rejected"))
    return `Submit evidence for milestone ${n}`;
  if (roles.includes("inspector") && cur.status === "submitted") return `Inspect milestone ${n}`;
  if (roles.includes("client") && cur.status === "approved" && !cur.clientApproved) return `Sign off milestone ${n}`;
  return null;
}

/** The real demo job, read straight from Solana, rendered as the hero image. */
function LiveJobPreview({ address }: { address: string }) {
  const program = useProgram();
  const [job, setJob] = useState<E.Job | null>(null);
  const [meta, setMeta] = useState<B.JobMeta | null>(null);
  const [check, setCheck] = useState<B.AiCheck | null>(null);

  useEffect(() => {
    let off = false;
    E.fetchJob(program, new PublicKey(address))
      .then(async (j) => {
        if (off) return;
        setJob(j);
        B.loadMeta(address, j.client.toBase58()).then((m) => !off && setMeta(m)).catch(() => {});
        const withEvidence = j.milestones.filter((m) => m.submittedAt > 0 && m.evidenceUri.startsWith("sb:"));
        const m = withEvidence[withEvidence.length - 1];
        if (m) B.latestCheck(address, m.index, m.evidenceHash).then((c) => !off && setCheck(c)).catch(() => {});
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [program, address]);

  if (!job) return <div className="preview-card skeleton">Reading the live job from Solana…</div>;
  const photo = job.milestones.find((m) => m.evidenceUri.startsWith("sb:"));
  const photoUrl = photo ? B.evidenceUrl(photo.evidenceUri) : null;
  const inEscrow = job.totalAmount - job.releasedAmount - job.refundedAmount;

  return (
    <a className="preview-card" href={`#/job/${address}`}>
      <div className="pc-top">
        <span className="live">● Live job · devnet</span>
        <span className={`badge ${job.status}`}>{job.status}</span>
      </div>
      <b className="pc-title">{meta?.title || "Construction job"}</b>
      <span className="muted small">{meta?.site || short(address)}</span>
      <div className="pc-stats">
        <div>
          <span>Paid</span>
          <b className="okc">{E.fromBase(job.releasedAmount)}</b>
        </div>
        <div>
          <span>In escrow</span>
          <b>{E.fromBase(inEscrow)}</b>
        </div>
        <div>
          <span>Total {E.unit(job)}</span>
          <b>{E.fromBase(job.totalAmount)}</b>
        </div>
      </div>
      <Progress job={job} />
      <ul className="pc-list">
        {job.milestones.map((m) => (
          <li key={m.index} className={m.status}>
            <span className="pc-dot">{m.status === "released" ? "✓" : m.index + 1}</span>
            <span className="pc-label">{meta?.milestones?.[m.index]?.label || `Milestone ${m.index + 1}`}</span>
            <span className="pc-amt">{E.fromBase(m.amount)}</span>
            <span className={`badge ${m.status}`}>{STATUS_TEXT[m.status]}</span>
          </li>
        ))}
      </ul>
      {(photoUrl || check) && (
        <div className="pc-evidence">
          {photoUrl && <img src={photoUrl} alt="Site evidence" loading="lazy" />}
          <div>
            <span className="muted small">Evidence · SHA-256 on-chain</span>
            {photo && <code>{photo.evidenceHash.slice(0, 20)}…</code>}
            {check && (
              <span className={`badge ${check.verdict}`}>
                AI: {VERDICT_TEXT[check.verdict]}
                {check.confidence != null ? ` · ${Math.round(check.confidence * 100)}%` : ""}
              </span>
            )}
          </div>
        </div>
      )}
      <span className="pc-open">Open this job →</span>
    </a>
  );
}

function Progress({ job }: { job: E.Job }) {
  const pct = (n: number) => `${(100 * n) / Math.max(job.totalAmount, 1)}%`;
  return (
    <div className="progress">
      <div className="paid" style={{ width: pct(job.releasedAmount) }} />
      <div className="refunded" style={{ width: pct(job.refundedAmount) }} />
    </div>
  );
}

// ---- create job --------------------------------------------------------------
function CreateJob({ run }: { run: Run }) {
  const program = useProgram();
  const { publicKey } = useWallet();
  const [contractor, setContractor] = useState("");
  const [inspector, setInspector] = useState("");
  const [mint, setMint] = useState(E.DEVNET_USDC.toBase58());
  const [reviewHours, setReviewHours] = useState("48");
  const [deadlineDays, setDeadlineDays] = useState("90");
  const [title, setTitle] = useState("2-bedroom bungalow");
  const [site, setSite] = useState("");
  const [rows, setRows] = useState([
    { label: "Foundation to DPC", boq: "Excavation, blinding, footing concrete, 9\" blockwork to DPC level", amount: "500" },
    { label: "Blockwork to lintel", boq: "Oversite concrete, 6\" sandcrete blockwork to lintel level, lintel cast", amount: "800" },
    { label: "Roofing", boq: "Timber trusses, longspan aluminium roofing sheets, fascia", amount: "700" },
  ]);
  const [err, setErr] = useState("");

  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  const submit = async () => {
    setErr("");
    if (!publicKey) return;
    let c: PublicKey, i: PublicKey, m: PublicKey;
    try {
      c = new PublicKey(contractor.trim());
      i = new PublicKey(inspector.trim());
      m = new PublicKey(mint.trim());
    } catch {
      return setErr("Contractor, inspector and mint must be valid Solana addresses.");
    }
    if (rows.some((r) => !(Number(r.amount) > 0))) return setErr("Every milestone needs an amount above 0.");
    let created: PublicKey | null = null;
    const ok = await run("Creating job", async () => {
      const { sig, job } = await E.createJob(program, publicKey, {
        contractor: c,
        inspector: i,
        mint: m,
        amounts: rows.map((r) => E.toBase(r.amount)),
        reviewWindowSecs: Math.round(Number(reviewHours) * 3600),
        deadline: Math.floor(Date.now() / 1000) + Math.round(Number(deadlineDays) * 86400),
      });
      created = job;
      await B.saveMeta(job.toBase58(), publicKey.toBase58(), {
        title: title.trim() || "Untitled project",
        site: site.trim() || null,
        milestones: rows.map((r, i) => ({ label: r.label.trim() || `Milestone ${i + 1}`, boq: r.boq.trim() })),
      });
      return sig;
    });
    if (ok && created) go(`job/${(created as PublicKey).toBase58()}`);
  };

  if (!publicKey) return <p className="muted center">Connect a wallet to create a job.</p>;

  return (
    <section className="panel narrow">
      <h2>New job</h2>
      <p className="muted">You are the client. You'll fund the escrow on the next screen.</p>

      <label>Project</label>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. 2-bedroom bungalow" />
      <label>Site location</label>
      <input value={site} onChange={(e) => setSite(e.target.value)} placeholder="e.g. Ikorodu, Lagos" />
      <label>Contractor wallet</label>
      <input value={contractor} onChange={(e) => setContractor(e.target.value)} placeholder="Wallet that gets paid" />
      <label>Inspector wallet</label>
      <input
        value={inspector}
        onChange={(e) => setInspector(e.target.value)}
        placeholder="Independent engineer who verifies the work"
      />

      <h3>Milestones</h3>
      {rows.map((r, idx) => (
        <div className="milestone-row" key={idx}>
          <span className="idx">{idx + 1}</span>
          <input
            value={r.label}
            onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, label: e.target.value } : x)))}
            placeholder="Milestone name"
          />
          <input
            className="amt"
            type="number"
            min="0"
            value={r.amount}
            onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, amount: e.target.value } : x)))}
          />
          <span className="muted">USDC</span>
          {rows.length > 1 && (
            <button className="ghost" onClick={() => setRows(rows.filter((_, j) => j !== idx))}>
              ✕
            </button>
          )}
          <input
            className="boq"
            value={r.boq}
            onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, boq: e.target.value } : x)))}
            placeholder="Scope / BOQ items the inspector and AI check against"
          />
        </div>
      ))}
      {rows.length < 6 && (
        <button className="ghost" onClick={() => setRows([...rows, { label: "", boq: "", amount: "" }])}>
          + Add milestone
        </button>
      )}
      <p className="total">Total locked: {total.toLocaleString()} USDC</p>

      <details>
        <summary>Advanced</summary>
        <label>Review window (hours) — after inspector approval, pay out automatically if the client stays silent</label>
        <input type="number" value={reviewHours} onChange={(e) => setReviewHours(e.target.value)} />
        <label>Job deadline (days) — after this, unverified milestones can be refunded to the client</label>
        <input type="number" value={deadlineDays} onChange={(e) => setDeadlineDays(e.target.value)} />
        <label>Token mint (defaults to devnet USDC)</label>
        <input value={mint} onChange={(e) => setMint(e.target.value)} />
      </details>

      {!B.backendReady && (
        <p className="muted small">Backend not configured: milestone descriptions are only saved in this browser.</p>
      )}
      {err && <p className="error">{err}</p>}
      <button className="primary" onClick={submit}>
        Create job
      </button>
    </section>
  );
}

// ---- job view ----------------------------------------------------------------
function JobView({ address, run }: { address: string; run: Run }) {
  const program = useProgram();
  const { publicKey } = useWallet();
  const now = useNow();
  const [job, setJob] = useState<E.Job | null>(null);
  const [meta, setMeta] = useState<B.JobMeta | null>(null);
  const [err, setErr] = useState("");
  const [closed, setClosed] = useState(false);

  const jobKey = useMemo(() => {
    try {
      return new PublicKey(address);
    } catch {
      return null;
    }
  }, [address]);

  const refresh = useCallback(async () => {
    if (!jobKey) return;
    try {
      const j = await E.fetchJob(program, jobKey);
      setJob(j);
      setErr("");
      B.loadMeta(j.address.toBase58(), j.client.toBase58()).then(setMeta).catch(() => {});
    } catch (e) {
      if (E.isMissingAccount(e)) setClosed(true);
      else setErr(E.errMsg(e));
    }
  }, [program, jobKey]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (!jobKey) return <p className="error center">Invalid job address.</p>;
  if (closed)
    return (
      <section className="panel narrow center-panel">
        <h2>This job is closed</h2>
        <p className="muted">
          Either it was settled and the client reclaimed its rent, or the address never held a job. Every past
          transaction stays public on Solana.
        </p>
        <div className="row">
          <a className="button" href={explorer("address", address)} target="_blank" rel="noreferrer">
            View its history on Explorer ↗
          </a>
          <a className="button" href="#/">
            Back home
          </a>
        </div>
      </section>
    );
  if (err) return <p className="error center">{err}</p>;
  if (!job) return <p className="muted center">Loading job…</p>;

  const roles = E.rolesOf(job, publicKey);
  const act = async (label: string, fn: () => Promise<string>) => {
    if (await run(label, fn)) await refresh();
  };
  const pastDeadline = now > job.deadline;
  const reclaimable = job.milestones.some((m) => ["pending", "submitted", "rejected"].includes(m.status));

  return (
    <>
      <section className="panel">
        <div className="job-head">
          <div>
            <span className={`badge ${job.status}`}>{job.status}</span>
            <h2>{meta?.title || "Construction job"}</h2>
            <p className="muted">
              {E.fromBase(job.totalAmount)} {E.unit(job)}{meta?.site ? ` · ${meta.site}` : ""}
            </p>
            <a className="muted" href={explorer("address", job.address.toBase58())} target="_blank" rel="noreferrer">
              {short(job.address)} ↗
            </a>
          </div>
          <div className="stats">
            <div>
              <span>Paid</span>
              <b>{E.fromBase(job.releasedAmount)}</b>
            </div>
            <div>
              <span>Refunded</span>
              <b>{E.fromBase(job.refundedAmount)}</b>
            </div>
            <div>
              <span>In escrow</span>
              <b>{E.fromBase(job.status === "created" ? 0 : job.totalAmount - job.releasedAmount - job.refundedAmount)}</b>
            </div>
          </div>
        </div>
        <Progress job={job} />

        <div className="parties">
          {(["client", "contractor", "inspector"] as E.Role[]).map((r) => (
            <div key={r} className={roles.includes(r) ? "me" : ""}>
              <span>{r}</span>
              <a href={explorer("address", job[r].toBase58())} target="_blank" rel="noreferrer">
                {short(job[r])}
              </a>
              {roles.includes(r) && <em>you</em>}
            </div>
          ))}
        </div>

        {!publicKey && (
          <div className="callout muted">
            You're viewing this job read-only. Connect the client, contractor or inspector wallet to act on it.
          </div>
        )}

        <p className="muted small">
          Review window {fmtDuration(job.reviewWindow)} · Deadline {fmtDate(job.deadline)}
          {pastDeadline && " (passed)"}
        </p>

        {job.status === "created" && roles.includes("client") && (
          <div className="callout">
            <span>Lock {E.fromBase(job.totalAmount)} {E.unit(job)} into escrow to start the job.</span>
            <button className="primary" onClick={() => act("Funding escrow", () => E.fundJob(program, job))}>
              Fund escrow
            </button>
          </div>
        )}
        {job.status === "created" && roles.includes("client") && (
          <div className="callout muted">
            <span>Changed your mind before funding? Cancel the job and get its rent back.</span>
            <button
              className="ghost"
              onClick={async () => {
                if (await run("Cancelling job", () => E.closeJob(program, job))) go("");
              }}
            >
              Cancel job
            </button>
          </div>
        )}
        {job.status === "completed" && roles.includes("client") && (
          <div className="callout">
            <span>Everything is paid or refunded. Close the job to get its account rent (SOL) back. History stays on-chain.</span>
            <button
              onClick={async () => {
                if (await run("Closing job", () => E.closeJob(program, job))) go("");
              }}
            >
              Close job &amp; reclaim rent
            </button>
          </div>
        )}
        {job.status === "created" && !roles.includes("client") && (
          <div className="callout muted">Waiting for the client to fund the escrow.</div>
        )}
        {job.status === "active" && roles.includes("client") && pastDeadline && reclaimable && (
          <div className="callout">
            <span>The deadline has passed. Unverified milestones can be refunded to you.</span>
            <button onClick={() => act("Reclaiming funds", () => E.reclaimRemaining(program, job))}>
              Reclaim unverified funds
            </button>
          </div>
        )}
      </section>

      <section>
        <h2>Milestones</h2>
        <ol className="timeline">
          {job.milestones.map((m) => (
            <MilestoneCard
              key={m.index}
              m={m}
              meta={meta?.milestones?.[m.index]}
              job={job}
              roles={roles}
              now={now}
              program={program}
              act={act}
            />
          ))}
        </ol>
      </section>
    </>
  );
}

function MilestoneCard(props: {
  m: E.Milestone;
  meta?: B.MilestoneMeta;
  job: E.Job;
  roles: E.Role[];
  now: number;
  program: Program;
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
}) {
  const { m, meta, job, roles, now, program, act } = props;
  const label = meta?.label || `Milestone ${m.index + 1}`;
  const { publicKey } = useWallet();
  const [file, setFile] = useState<File | null>(null);
  const [uri, setUri] = useState("");
  const [hashHex, setHashHex] = useState("");

  const active = job.status === "active";
  const prevReleased = m.index === 0 || job.milestones[m.index - 1].status === "released";
  const canSubmit = active && roles.includes("contractor") && prevReleased && ["pending", "rejected"].includes(m.status);
  const canAttest = active && roles.includes("inspector") && m.status === "submitted";
  const canClientApprove =
    active && roles.includes("client") && !m.clientApproved && ["submitted", "approved"].includes(m.status);
  const windowEnd = m.attestedAt + job.reviewWindow;
  const releasable = active && m.status === "approved" && (m.clientApproved || now >= windowEnd);

  const onFile = async (raw: File | null) => {
    if (!raw) {
      setFile(null);
      return setHashHex("");
    }
    try {
      const f = await B.prepareEvidence(raw);
      setFile(f);
      const h = await E.sha256File(f);
      setHashHex(h.map((x) => x.toString(16).padStart(2, "0")).join(""));
    } catch (e: any) {
      setFile(null);
      setHashHex("");
      alertBox(e?.message ?? String(e));
    }
  };

  return (
    <li className={`step ${m.status}`}>
      <div className="dot">{m.status === "released" ? "✓" : m.index + 1}</div>
      <div className="step-body">
        <div className="step-head">
          <div>
            <h3>{label}</h3>
            {meta?.boq && <p className="muted small boq-text">{meta.boq}</p>}
            <span className={`badge ${m.status}`}>{STATUS_TEXT[m.status]}</span>
            {m.clientApproved && m.status !== "released" && <span className="badge ok">Client signed off</span>}
          </div>
          <div className="amount">{E.fromBase(m.amount)} {E.unit(job)}</div>
        </div>

        {m.submittedAt > 0 && (
          <div className="evidence">
            <div>
              <span>Evidence hash</span>
              <code title={m.evidenceHash}>{m.evidenceHash.slice(0, 16)}…</code>
            </div>
            {m.evidenceUri && (
              <div>
                <span>Evidence</span>
                {B.evidenceUrl(m.evidenceUri) ? (
                  <a href={B.evidenceUrl(m.evidenceUri)!} target="_blank" rel="noreferrer">
                    Open file ↗
                  </a>
                ) : (
                  <code>{m.evidenceUri.slice(0, 48)}</code>
                )}
              </div>
            )}
            <div>
              <span>Submitted</span>
              {fmtDate(m.submittedAt)}
            </div>
            {m.status === "approved" && !m.clientApproved && (
              <div>
                <span>Auto-release</span>
                {now >= windowEnd ? "available now" : `in ${fmtDuration(windowEnd - now)}`}
              </div>
            )}
          </div>
        )}

        {m.submittedAt > 0 && <EvidencePreview uri={m.evidenceUri} />}
        {m.submittedAt > 0 && ["submitted", "approved", "rejected", "released"].includes(m.status) && (
          <AiPanel job={job} m={m} highlight={roles.includes("inspector")} />
        )}

        {canSubmit && (
          <div className="action">
            <label>Upload a site photo of the finished work. It's fingerprinted (SHA-256) in your browser and the fingerprint goes on-chain.</label>
            <input type="file" accept={B.ACCEPTED_EVIDENCE} onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
            {hashHex && file && (
              <code className="small">
                {(file.size / 1024).toFixed(0)} KB · SHA-256 {hashHex.slice(0, 24)}…
              </code>
            )}
            {!B.backendReady && (
              <input
                placeholder="Link to the evidence (Drive, IPFS…), optional"
                value={uri}
                maxLength={96}
                onChange={(e) => setUri(e.target.value)}
              />
            )}
            <button
              className="primary"
              disabled={!file}
              onClick={async () => {
                await act("Submitting evidence", async () => {
                  const h = await E.sha256File(file!);
                  const hex = h.map((x) => x.toString(16).padStart(2, "0")).join("");
                  const evidenceUri = B.backendReady
                    ? await B.uploadEvidence(job.address.toBase58(), m.index, file!, hex)
                    : uri.trim() || `file:${file!.name}`.slice(0, 96);
                  return E.submitMilestone(program, job, m.index, h, evidenceUri);
                });
              }}
            >
              {m.status === "rejected" ? "Resubmit evidence" : "Submit evidence"}
            </button>
          </div>
        )}

        {canAttest && (
          <div className="action row">
            <span className="muted">Check the evidence against the site and BOQ, then:</span>
            <button className="primary" onClick={() => act("Approving work", () => E.attestMilestone(program, job, m.index, true))}>
              Approve work
            </button>
            <button className="danger" onClick={() => act("Rejecting work", () => E.attestMilestone(program, job, m.index, false))}>
              Reject
            </button>
          </div>
        )}

        {canClientApprove && (
          <div className="action row">
            <span className="muted">
              {m.status === "submitted"
                ? "Pre-approve so payment goes out as soon as the inspector signs off."
                : "Sign off to pay now instead of waiting for the review window."}
            </span>
            <button onClick={() => act("Signing off", () => E.approveMilestone(program, job, m.index))}>Sign off</button>
          </div>
        )}

        {active && m.status === "approved" && <BlinkShare job={job.address.toBase58()} />}

        {releasable && publicKey && (
          <div className="action row">
            <span className="muted">Conditions met. Anyone can trigger the payout.</span>
            <button
              className="primary"
              onClick={() => act("Releasing payment", () => E.releaseMilestone(program, publicKey, job, m.index))}
            >
              Release {E.fromBase(m.amount)} {E.unit(job)}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

/** Share the permissionless payout as a Solana Action (Blink). */
function BlinkShare({ job }: { job: string }) {
  const [copied, setCopied] = useState(false);
  const action = `${window.location.origin}/api/actions/release?job=${job}`;
  const dial = `https://dial.to/?action=solana-action:${encodeURIComponent(action)}&cluster=devnet`;
  return (
    <div className="blink-share">
      <span className="muted small">
        Payout link (Blink): anyone can open it and release this payment from their wallet. The money can only go to the
        contractor.
      </span>
      <div className="row">
        <a className="button" href={dial} target="_blank" rel="noreferrer">
          Open as Blink ↗
        </a>
        <button
          className="ghost"
          onClick={() => {
            navigator.clipboard?.writeText(dial).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            });
          }}
        >
          {copied ? "Copied ✓" : "Copy link"}
        </button>
      </div>
    </div>
  );
}

function alertBox(msg: string) {
  window.setTimeout(() => window.alert(msg), 0);
}

function EvidencePreview({ uri }: { uri: string }) {
  const [broken, setBroken] = useState(false);
  const url = B.evidenceUrl(uri);
  if (!url || broken || /\.pdf$/i.test(uri)) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="preview">
      <img src={url} alt="Submitted evidence" loading="lazy" onError={() => setBroken(true)} />
    </a>
  );
}

const VERDICT_TEXT: Record<B.AiCheck["verdict"], string> = {
  supported: "Evidence supports this milestone",
  unclear: "Evidence is inconclusive",
  mismatch: "Evidence does not match the claim",
  integrity_failed: "File was changed after submission",
};

function AiPanel({ job, m, highlight }: { job: E.Job; m: E.Milestone; highlight: boolean }) {
  const [check, setCheck] = useState<B.AiCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const jobAddr = job.address.toBase58();

  useEffect(() => {
    setCheck(null);
    B.latestCheck(jobAddr, m.index, m.evidenceHash).then(setCheck).catch(() => {});
  }, [jobAddr, m.index, m.evidenceHash]);

  if (!B.backendReady || !m.evidenceUri.startsWith("sb:")) return null;
  const settled = m.status === "released";
  if (settled && !check) return null;

  const run = async (force: boolean) => {
    setBusy(true);
    setErr("");
    try {
      setCheck(await B.runAiCheck(jobAddr, m.index, force));
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`ai ${check?.verdict ?? ""} ${highlight ? "hl" : ""}`}>
      <div className="ai-head">
        <b>AI evidence check</b>
        <span className="muted small">Advisory only. The inspector decides.</span>
      </div>
      {check ? (
        <>
          <div className="ai-verdict">
            <span className={`badge ${check.verdict}`}>{VERDICT_TEXT[check.verdict]}</span>
            {check.confidence != null && check.verdict !== "integrity_failed" && (
              <span className="muted small">{Math.round(check.confidence * 100)}% confidence</span>
            )}
            <span className={`small ${check.hash_verified ? "okc" : "badc"}`}>
              {check.hash_verified ? "✓ File matches on-chain hash" : "✗ File does not match on-chain hash"}
            </span>
          </div>
          {check.observed_stage && (
            <p className="small">
              <span className="muted">Evidence shows: </span>
              {check.observed_stage}
            </p>
          )}
          <ul className="small">
            {check.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          {!settled && (
            <button className="ghost small" disabled={busy} onClick={() => run(true)}>
              {busy ? "Checking…" : "Re-run check"}
            </button>
          )}
        </>
      ) : (
        <button disabled={busy} onClick={() => run(false)}>
          {busy ? "Checking evidence…" : "Run AI evidence check"}
        </button>
      )}
      {err && <p className="error small">{err}</p>}
    </div>
  );
}
