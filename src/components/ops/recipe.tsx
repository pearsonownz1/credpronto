"use client";

import { Fragment, type CSSProperties } from "react";
import { AGENTS, agentsInSection, agentsInStep, RECIPE_STEPS } from "@/lib/ops/agents";
import { SECTIONS } from "@/lib/ops/sections";
import { AgentCard, Card, sectionStyle } from "./parts";

function Flow({ steps }: { steps: string[] }) {
  return (
    <div className="ops-flow">
      {steps.map((step, index) => (
        <Fragment key={step}>
          <span>{step}</span>
          {index < steps.length - 1 ? <i aria-hidden="true">→</i> : null}
        </Fragment>
      ))}
    </div>
  );
}

function Lane({ title, steps, style, className = "" }: { title: string; steps: string[]; style: CSSProperties; className?: string }) {
  return (
    <div className={`ops-lane ${className}`} style={style}>
      <div className="ops-lane-title">{title}</div>
      <Flow steps={steps} />
    </div>
  );
}

/** The canonical flow. Read it from top to bottom. */
export function BigPicture() {
  return (
    <Card kicker="The big picture">
      <div className="ops-lanes" data-testid="ops-big-picture">
        <Lane title="Inbound lane" steps={["Marketing", "Lead", "Sales"]} style={sectionStyle("sales_in")} />
        <Lane title="Outbound lane" steps={["Prospects", "Contacts", "Messages", "Replies", "Meeting"]} style={sectionStyle("sales_out")} />
        <div className="ops-merge">Both lanes end in a paid order ▼</div>
        <Lane
          className="full"
          title="One pipeline for every order"
          steps={["Order", "Translation", "Staff review", "Mailing", "Delivered", "Learning"]}
          style={{ "--w": "#f8fafc" } as CSSProperties}
        />
        <Lane
          className="full dashed"
          title="Correction loop (optional)"
          steps={["Customer asks", "Support decides", "Translator revises", "QA re-checks", "Staff approves", "Reissue and new tracking"]}
          style={sectionStyle("corrections")}
        />
        <Lane
          className="full"
          title="Customer support layer"
          steps={["Before the sale", "While in progress", "Escalate to a person", "After delivery"]}
          style={sectionStyle("support")}
        />
      </div>
    </Card>
  );
}

export function Recipe() {
  return (
    <div className="ops-stack">
      <Card>
        <h2 className="ops-h" style={{ fontSize: 15 }}>
          The whole journey, from first contact to a mailed order
        </h2>
        <p className="ops-mute">
          Read from top to bottom. Each box names the agent, what starts it, what it produces, and where a person approves. The tags on
          each box say how that step runs today.
        </p>
        <div className="ops-legend">
          <span className="ops-pill claude">AI agent</span>
          <span className="ops-pill person">CredPronto staff or customer</span>
          <span className="ops-pill person">A person approves</span>
          <span className="ops-pill free">No approval needed</span>
          <span className="ops-pill off">Not connected</span>
        </div>
      </Card>
      <BigPicture />
      {RECIPE_STEPS.map((step) => (
        <div key={step.step} className="ops-stack" style={{ gap: 8 }}>
          <div className="ops-recipe-step" style={sectionStyle(step.section)}>
            <b>
              {step.step}. {step.title}
            </b>
            <span className="ops-mute ops-right">{step.subtitle}</span>
          </div>
          <div className="ops-agent-grid">
            {agentsInStep(step.step).map((agent) => (
              <AgentCard key={agent.id} agent={agent} />
            ))}
          </div>
          {step.footnote ? <p className="ops-dim">{step.footnote}</p> : null}
        </div>
      ))}
    </div>
  );
}

/** Every agent, grouped by section, with its status, last action and a short log. */
export function Roster() {
  return (
    <div className="ops-stack">
      <p className="ops-mute">
        {AGENTS.length} agents and roles. Use this view to inspect the workers rather than the work.
      </p>
      {SECTIONS.filter((section) => section.id !== "overview").map((section) => {
        const agents = agentsInSection(section.id);
        if (agents.length === 0) return null;
        return (
          <div key={section.id} className="ops-stack" style={{ gap: 8 }}>
            <div className="ops-recipe-step" style={sectionStyle(section.id)}>
              <b>{section.label}</b>
              <span className="ops-mute ops-right">{section.purpose}</span>
            </div>
            <div className="ops-agent-grid">
              {agents.map((agent) => (
                <AgentCard key={agent.id} agent={agent} full />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
