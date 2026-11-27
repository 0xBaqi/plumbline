import { useEffect, useState, type ReactNode } from "react";
import * as B from "./backend";

const PROGRAM_ID = "3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo";
const SETTLED_JOB = "5KY5cZgZ4atX2tY4yuipp2cQmQaHpSX287GWuCmsWaaW";
const explorer = (kind: "address" | "tx", v: string) => `https://explorer.solana.com/${kind}/${v}?cluster=devnet`;

const STEPS = [
  {
    n: "01",
    who: "Client",
    title: "Lock the money per milestone",
    body:
      "The client lists the stages of the job (foundation, blockwork, roofing…) with an amount and a scope for each, names the contractor and an independent inspector, and deposits the full sum in USDC. The money sits in a vault that only the program can open. Not the client, not the contractor, not us.",
  },
  {
    n: "02",
    who: "Contractor",
    title: "Submit evidence from site",
    body:
      "When a stage is done, the contractor uploads a site photo. The browser fingerprints it (SHA-256) and the fingerprint is written on-chain with the submission, so the file can never be quietly swapped later. Stages are paid in order, so nobody can claim the roof before the foundation.",
  },
  {
    n: "03",
    who: "Inspector",
    title: "Verify the work independently",
    body:
      "A registered engineer or site inspector reviews the evidence, ideally against the site itself, and approves or rejects on-chain. An AI check can read the photo first and flag mismatches, but only the inspector's signature counts. A rejection sends the stage back to the contractor to fix and resubmit.",
  },
  {
    n: "04",
    who: "Anyone",
    title: "Payment releases, on rules",
    body:
      "Once the inspector approves, the client can sign off to pay immediately. If the client goes silent, payment releases automatically after the review window, so attested work can't be held hostage. Anyone can trigger the release; the money can only ever go to the contractor on record.",
  },
];

const ROLES = [
  {
    role: "Client",
    tag: "Funds the job",
    points: [
      "Locks USDC once, up front, per milestone",
      "Sees every submission, photo and AI report",
      "Can speed payment up, but can't block attested work forever",
      "Gets unverified stages refunded after the deadline",
    ],
  },
  {
    role: "Contractor",
    tag: "Does the work",
    points: [
      "Knows the money exists before mobilising to site",
      "Gets paid stage by stage, not at the end",
      "Can resubmit if a stage is rejected",
      "Paid automatically once the review window passes",
    ],
  },
  {
    role: "Inspector",
    tag: "Verifies the work",
    points: [
      "The only party that can approve a stage",
      "Sees the scope (BOQ) the stage is judged against",
      "Gets an AI second opinion on every photo",
      "Their signature is public and permanent",
    ],
  },
];

const GUARANTEES = [
  ["No payout without the inspector", "The program refuses every release until the inspector has approved that exact stage."],
  ["No hostage-taking", "After approval, a silent client can't stall: the payout opens when the review window ends."],
  ["No redirecting money", "Releases go only to the contractor's token account recorded on the job. A caller can't point it elsewhere."],
  ["No skipping stages", "Each milestone needs the one before it paid. Roofing can't be claimed before the foundation."],
  ["No double payment", "Every stage moves to Released exactly once; a second release is rejected."],
  ["No swapped evidence", "The SHA-256 of the evidence is on-chain. The AI check re-hashes the stored file and refuses if it changed."],
  ["No one wears two hats", "Client, contractor and inspector must be three different wallets."],
  ["No money stuck forever", "After the deadline, the client reclaims stages that were never verified. Approved work stays payable."],
];

const FAQ = [
  [
    "Why USDC and not naira?",
    "A dollar stablecoin holds its value over a building project that can run for months, and it settles in seconds on Solana for a fraction of a cent. Off-ramping to naira happens through the usual exchanges and P2P channels.",
  ],
  [
    "What if the client and the inspector collude?",
    "In this version the client chooses the inspector, so collusion is possible, and we say so openly. The contractor still sees everything on-chain before starting. The next version adds an inspector registry with staked deposits and a public track record of past attestations.",
  ],
  [
    "Does the AI decide who gets paid?",
    "No. The AI check is advisory. It reads the photo against the claimed stage and its scope and reports supported, unclear or mismatch with reasons. It never signs a transaction. Only the inspector can approve.",
  ],
  [
    "Can a photo prove the work is good?",
    "No, and we don't pretend it can. A photo can show that a stage exists, not that the concrete mix was right or the steel was the specified grade. That's why an engineer signs off, and why the AI's reasons point out what to check in person.",
  ],
  [
    "Where is the evidence stored?",
    "The photo lives in storage; its fingerprint lives on Solana. Anyone can re-hash the file and compare. If someone replaces it, the mismatch is detectable, and the AI check refuses to run on it.",
  ],
  [
    "What does it cost to use?",
    "On devnet, nothing. On mainnet, each action is a normal Solana transaction, typically well under a cent. Plumbline takes no fee in this version.",
  ],
  [
    "Is this live?",
    "Yes, on Solana devnet. The program is deployed, real jobs have been created, funded and paid out, and every transaction is public on Solana Explorer. Links are below.",
  ],
];

const ROADMAP = [
  ["Now", "Three-party escrow on devnet, evidence fingerprinting, AI evidence check, read-only job pages anyone can open."],
  ["Next", "Dispute and appeal with a second inspector; multiple photos per stage; geotag and timestamp checks on photos."],
  ["Then", "Inspector registry with staked deposits and public attestation history; descriptions hashed into the job account."],
  ["Later", "Naira on/off-ramp partners, mainnet launch with a pilot developer, and BOQ import from quantity surveyors' sheets."],
];

const FLAGGED_JOB = "BNA8cKx58nErzP9vGyp7QyxfXRpQxA9uE6GqZ1rGvunp";
export const DEMO_JOB = "5VcJLHdjtgZwPFTr23eXbuUEr6H7dRGwjsk57hNPRn8D";

const SHORT_STEPS = [
  { n: "1", title: "Lock", body: "Client deposits USDC per milestone into a program-owned vault." },
  { n: "2", title: "Prove", body: "Contractor uploads a site photo; its SHA-256 goes on-chain." },
  { n: "3", title: "Verify & pay", body: "Inspector approves, and the program pays the contractor." },
];

const WHY = [
  ["Inspector or nothing", "No stage pays out until an independent inspector approves it on-chain."],
  ["No hostage-taking", "A silent client can't sit on approved work: payout opens after the review window."],
  ["Tamper-evident evidence", "Swap the photo after submission and the hash check catches it."],
];

export default function Landing({
  onCreate,
  canCreate,
  preview,
}: {
  onCreate: () => void;
  canCreate: boolean;
  preview: ReactNode;
}) {
  return (
    <div className="landing">
      <section className="hero2">
        <div className="hero-copy">
          <p className="eyebrow">Construction escrow on Solana · built in Lagos</p>
          <h1>Pay for building work only when it checks true.</h1>
          <p className="lead">
            The client locks USDC per stage. The contractor uploads site evidence. An independent inspector verifies it
            before the program releases a single dollar.
          </p>
          <div className="row">
            <button className="primary big" onClick={onCreate} title={canCreate ? "" : "Connect a wallet first"}>
              {canCreate ? "Create a job" : "Connect wallet to start"}
            </button>
            <a className="button big" href={`#/job/${DEMO_JOB}`}>
              Open the live job →
            </a>
          </div>
          <div className="proof-strip">
            <span>● Live on Solana devnet</span>
            <a href={explorer("address", PROGRAM_ID)} target="_blank" rel="noreferrer">
              Program {PROGRAM_ID.slice(0, 4)}…{PROGRAM_ID.slice(-4)} ↗
            </a>
            <a href="https://github.com/0xBaqi/plumbline" target="_blank" rel="noreferrer">
              Open source ↗
            </a>
          </div>
        </div>
        <div className="hero-preview">{preview}</div>
      </section>

      <section className="strip3">
        {SHORT_STEPS.map((s) => (
          <div key={s.n}>
            <span className="num">{s.n}</span>
            <div>
              <b>{s.title}</b>
              <p>{s.body}</p>
            </div>
          </div>
        ))}
      </section>

      <section className="block tight">
        <div className="why">
          {WHY.map(([t, d]) => (
            <div key={t}>
              <b>{t}</b>
              <span>{d}</span>
            </div>
          ))}
        </div>
        <p className="more">
          <a href="#/how/guarantees">All 8 rules the program enforces →</a>
          <a href="#/how/ai">How the AI check works →</a>
          <a href="#/how/try">Try it with three wallets →</a>
        </p>
      </section>

      <section className="block tight">
        <h2>Proof, not promises</h2>
        <div className="proof">
          <a href={`#/job/${DEMO_JOB}`}>
            <b>A live job</b>
            <span>Photo fingerprinted on-chain, AI-checked, inspected, paid</span>
          </a>
          <a href={`#/job/${FLAGGED_JOB}`}>
            <b>A claim the AI flagged</b>
            <span>"Roofing" claimed with a photo of rebar work: mismatch, 98%</span>
          </a>
          <a href={`#/job/${SETTLED_JOB}`}>
            <b>A rejected-then-paid job</b>
            <span>Submitted, rejected, resubmitted, approved, released</span>
          </a>
          <a href="https://github.com/0xBaqi/plumbline" target="_blank" rel="noreferrer">
            <b>The code</b>
            <span>Program, tests, app and AI check ↗</span>
          </a>
        </div>
      </section>
    </div>
  );
}

function useScrollTo(section?: string) {
  useEffect(() => {
    const el = section ? document.getElementById(`sec-${section}`) : null;
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    else window.scrollTo(0, 0);
  }, [section]);
}

export function HowItWorks({ section }: { section?: string }) {
  useScrollTo(section);
  return (
    <div className="landing how">
      <section className="page-head">
        <a className="muted small" href="#/">← Back to Plumbline</a>
        <h1>How Plumbline works</h1>
        <p className="lead">
          The full picture: the problem, the flow, who does what, the rules the Solana program enforces, how the AI
          check works and what's on-chain versus off.
        </p>
        <nav className="toc">
          <a href="#/how/problem">Problem</a>
          <a href="#/how/flow">Flow</a>
          <a href="#/how/roles">Roles</a>
          <a href="#/how/guarantees">Guarantees</a>
          <a href="#/how/ai">AI check</a>
          <a href="#/how/try">Try it</a>
          <a href="#/how/faq">FAQ</a>
          <a href="#/how/contact">Contact</a>
        </nav>
      </section>

      <section id="sec-problem" className="block">
        <h2>The problem</h2>
        <div className="two-col">
          <div>
            <p>
              Most buildings in Nigeria are paid for in stages, on trust. A client sends money for the foundation and hopes
              it's poured. A relative abroad funds a house back home and hears it's "almost at roofing" for a year. A
              contractor finishes a stage and waits weeks for a client who keeps finding reasons not to pay.
            </p>
            <p>
              Both sides carry the risk, and the tools they use (bank transfers, WhatsApp photos, verbal promises) can't
              enforce anything. When trust breaks, sites are abandoned half-built and the money is gone.
            </p>
          </div>
          <ul className="pain">
            <li>
              <b>Clients</b> pay ahead for work they can't see and can't verify.
            </li>
            <li>
              <b>Contractors</b> finish work and chase payment that may never come.
            </li>
            <li>
              <b>Engineers</b> inspect sites, but their sign-off has no direct link to the money.
            </li>
            <li>
              <b>Photos</b> on WhatsApp can be old, reused, or from someone else's site.
            </li>
          </ul>
        </div>
      </section>

      <section id="sec-flow" className="block">
        <h2>How it works</h2>
        <div className="steps">
          {STEPS.map((s) => (
            <div key={s.n} className="step-card">
              <div className="step-top">
                <span className="num">{s.n}</span>
                <span className="who">{s.who}</span>
              </div>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="sec-roles" className="block">
        <h2>Three roles, three wallets</h2>
        <p className="muted">
          Every job has exactly three parties, and the program won't let one wallet play two roles. The inspector is the
          piece that makes this different from an ordinary escrow: verification by someone who isn't paying and isn't
          being paid.
        </p>
        <div className="roles">
          {ROLES.map((r) => (
            <div key={r.role} className="role-card">
              <h3>{r.role}</h3>
              <span className="tag">{r.tag}</span>
              <ul>
                {r.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section id="sec-guarantees" className="block">
        <h2>What the program guarantees</h2>
        <p className="muted">
          These rules live in the Solana program itself (Rust, Anchor), not in our server. They're tested on a local
          validator and against real devnet transactions. During devnet testing the program is upgradeable by its
          deployer; for mainnet, upgrade rights move to a multisig or are frozen so the rules can't be changed under a
          live job.
        </p>
        <div className="guarantees">
          {GUARANTEES.map(([t, d]) => (
            <div key={t} className="g">
              <b>{t}</b>
              <span>{d}</span>
            </div>
          ))}
        </div>
      </section>

      <section id="sec-ai" className="block">
        <h2>The AI evidence check</h2>
        <div className="two-col">
          <div>
            <p>
              Before the inspector decides, anyone on the job can run an AI check on the submitted photo. The server reads
              the milestone straight from Solana, downloads the photo, and recomputes its fingerprint. If the file doesn't
              match the one the contractor committed on-chain, the check stops and says so.
            </p>
            <p>
              Otherwise a vision model compares the photo against the claimed stage, its scope (BOQ) and a reference
              sequence of Nigerian building stages, from setting out and foundation, through DPC, oversite and blockwork to
              lintel and wall plate, to roofing. It answers with a verdict, the stage it actually sees, and specific
              things to check in person.
            </p>
          </div>
          <div className="ai-demo">
            <div className="ai-row">
              <span className="badge supported">Evidence supports this milestone</span>
            </div>
            <div className="ai-row">
              <span className="badge unclear">Evidence is inconclusive</span>
            </div>
            <div className="ai-row">
              <span className="badge mismatch">Evidence does not match the claim</span>
            </div>
            <div className="ai-row">
              <span className="badge integrity_failed">File was changed after submission</span>
            </div>
            <p className="small muted">
              Advisory only. The AI never signs a transaction and never moves money; it gives the inspector a second
              opinion and a checklist.
            </p>
          </div>
        </div>
      </section>

      <section className="block">
        <h2>On-chain vs off-chain</h2>
        <table className="split">
          <thead>
            <tr>
              <th>On Solana (enforced, public, permanent)</th>
              <th>Off-chain (stored, verifiable)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Who the client, contractor and inspector are</td>
              <td>Project title, site location, milestone names and BOQ scope</td>
            </tr>
            <tr>
              <td>Amount per milestone, locked in a program-owned vault</td>
              <td>The evidence photos themselves</td>
            </tr>
            <tr>
              <td>Evidence fingerprint (SHA-256) and when it was submitted</td>
              <td>AI check reports</td>
            </tr>
            <tr>
              <td>Every approval, rejection, sign-off, release and refund</td>
              <td>Contact messages</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="block">
        <h2>Who it's for</h2>
        <div className="uses">
          <div>
            <h3>Building from abroad</h3>
            <p>
              Nigerians abroad funding a house back home, who can't visit the site and are tired of paying for progress
              they can't verify.
            </p>
          </div>
          <div>
            <h3>Small developers and estates</h3>
            <p>Developers running several sites with multiple contractors, who want one clear record of what was paid for what.</p>
          </div>
          <div>
            <h3>Contractors who deliver</h3>
            <p>
              Contractors who want proof the money exists before they mobilise, and a fair, automatic way to get paid for
              finished stages.
            </p>
          </div>
          <div>
            <h3>Engineers and inspectors</h3>
            <p>Registered engineers whose site inspections become the thing that releases payment, with a permanent record.</p>
          </div>
        </div>
      </section>

      <section id="sec-try" className="block">
        <h2>Try it in 5 minutes</h2>
        <ol className="try">
          <li>
            Install <b>Phantom</b>, switch it to <b>Devnet</b> (Settings → Developer settings → Testnet mode) and create three
            accounts: Client, Contractor, Inspector.
          </li>
          <li>
            Get free devnet SOL for each at{" "}
            <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">
              faucet.solana.com
            </a>{" "}
            and devnet USDC for the Client at{" "}
            <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">
              faucet.circle.com
            </a>
            .
          </li>
          <li>As the Client, connect, tap <b>Create a job</b>, paste the Contractor and Inspector addresses, then <b>Fund escrow</b>.</li>
          <li>Switch to the Contractor, open the job and upload a site photo for milestone 1.</li>
          <li>Switch to the Inspector, run the <b>AI evidence check</b>, then approve or reject.</li>
          <li>Switch back to the Client, <b>Sign off</b> and <b>Release</b>. Check the Contractor's USDC balance.</li>
        </ol>
        <p className="muted small">
          Don't want to set up wallets? Open the <a href={`#/job/${DEMO_JOB}`}>live job with an AI check</a> or a{" "}
          <a href={`#/job/${SETTLED_JOB}`}>job that has already paid out</a>. Job pages are readable by anyone.
        </p>
      </section>

      <section className="block">
        <h2>Live proof</h2>
        <div className="proof">
          <a href={explorer("address", PROGRAM_ID)} target="_blank" rel="noreferrer">
            <b>The program</b>
            <span>Deployed Anchor program on Solana devnet ↗</span>
          </a>
          <a href={`#/job/${SETTLED_JOB}`}>
            <b>A job that paid out</b>
            <span>Submitted, rejected, resubmitted, approved, signed off, released</span>
          </a>
          <a href={`#/job/${DEMO_JOB}`}>
            <b>A job with real evidence</b>
            <span>Foundation reinforcement photo, fingerprint on-chain, AI check</span>
          </a>
          <a href="https://github.com/0xBaqi/plumbline" target="_blank" rel="noreferrer">
            <b>The code</b>
            <span>Program, tests, frontend and AI check, open source ↗</span>
          </a>
        </div>
      </section>

      <section id="sec-faq" className="block">
        <h2>Questions</h2>
        <div className="faq">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="block">
        <h2>Roadmap</h2>
        <div className="roadmap">
          {ROADMAP.map(([when, what]) => (
            <div key={when}>
              <span className="when">{when}</span>
              <p>{what}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="sec-contact" className="block about">
        <div className="two-col">
          <div>
            <h2>Built by Baronal Labs</h2>
            <p>
              Plumbline is built by <b>Abdulbakky Agboola (Baqi)</b>, a civil engineering student at the University of
              Lagos, under Baronal Labs, an independent product studio working on AI, blockchain and the tools that make
              them trustworthy.
            </p>
            <p>
              The idea comes from the site, not the whiteboard: the gap between what's been paid for and what's actually
              been built is a problem every engineer in Nigeria has seen.
            </p>
            <div className="links">
              <a href="https://x.com/0xBaqi" target="_blank" rel="noreferrer">X @0xBaqi</a>
              <a href="https://github.com/0xBaqi" target="_blank" rel="noreferrer">GitHub</a>
              <a href="https://t.me/baronal999" target="_blank" rel="noreferrer">Telegram</a>
              <a href="https://www.linkedin.com/in/abdulbakky-agboola-8bbb2a220" target="_blank" rel="noreferrer">LinkedIn</a>
            </div>
          </div>
          <ContactForm />
        </div>
      </section>
    </div>
  );
}

function ContactForm() {
  const [form, setForm] = useState({ name: "", contact: "", role: "client", message: "" });
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [err, setErr] = useState("");
  const set = (k: keyof typeof form) => (e: any) => setForm({ ...form, [k]: e.target.value });

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    if (!B.supabase) return setErr("Messaging isn't configured on this deployment. Reach out on X or Telegram.");
    if (form.message.trim().length < 5) return setErr("Add a short message.");
    setState("sending");
    const { error } = await B.supabase.from("contact_messages").insert({
      name: form.name.trim(),
      contact: form.contact.trim(),
      role: form.role,
      message: form.message.trim(),
    });
    if (error) {
      setState("error");
      setErr("Couldn't send. Please try again, or reach out on X or Telegram.");
      return;
    }
    setState("sent");
  };

  if (state === "sent") {
    return (
      <div className="contact sent">
        <h3>Message sent</h3>
        <p className="muted">Thanks. You'll hear back on the contact you left.</p>
      </div>
    );
  }

  return (
    <form className="contact" onSubmit={send}>
      <h3>Get in touch</h3>
      <p className="muted small">Building, contracting, inspecting, or want to pilot Plumbline on a real site? Say hello.</p>
      <label>Name</label>
      <input required maxLength={120} value={form.name} onChange={set("name")} />
      <label>Email, phone or Telegram</label>
      <input required maxLength={200} value={form.contact} onChange={set("contact")} />
      <label>I'm a…</label>
      <select value={form.role} onChange={set("role")}>
        <option value="client">Client / property owner</option>
        <option value="contractor">Contractor</option>
        <option value="engineer">Engineer / inspector</option>
        <option value="investor">Investor / partner</option>
        <option value="developer">Developer</option>
        <option value="other">Other</option>
      </select>
      <label>Message</label>
      <textarea required maxLength={4000} rows={4} value={form.message} onChange={set("message")} />
      {err && <p className="error small">{err}</p>}
      <button className="primary" disabled={state === "sending"}>
        {state === "sending" ? "Sending…" : "Send message"}
      </button>
    </form>
  );
}
