import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import type { UserCard, UserDetail, UserPrint } from "@shared/api";
import { relativeTime } from "@shared/format";
import { gramsText, type QuotaInput } from "@shared/quota";
import { RequestError, useSetQuota, useUser } from "@client/lib/api";
import { IdChip, JobBadge, Tag } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { NumberField } from "@client/ui/fields";
import { Dialog, Drawer } from "@client/ui/overlay";
import { PixelIcon } from "@client/ui/pixel/icons";
import { QuotaBar } from "@client/ui/quota-bar";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Skeleton } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";

import { RoleTag } from "./role-words";
import { Face } from "./user-card";

/*
 * One person, for an admin: who they are, how much filament they have used
 * against their limit (members: change it, take it off, or put it back to
 * the default), and every print they have sent, newest first.
 */

const SMALL_HEAD = "text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint";
const NO_LIMIT = { maker: "Makers have no limit", admin: "Admins have no limit" } as const;
const MAX_GRAMS = 100_000;

const longDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export function UserPanel({ code, seed, onClose }: { code: string | null; seed?: UserCard; onClose: () => void }) {
  // Keep showing the last person while the panel slides away.
  const last = useRef<string | null>(code);
  if (code) last.current = code;
  const shown = code ?? last.current;
  const query = useUser(shown);
  const detail = query.data?.code === shown ? query.data : undefined;
  const user: UserCard | undefined = detail ?? (seed?.code === shown ? seed : undefined);

  return (
    <Drawer
      open={Boolean(code)}
      onClose={onClose}
      width="36rem"
      title={user?.name ?? shown ?? ""}
      kicker={
        user && (
          <>
            <IdChip code={user.code} />
            <RoleTag role={user.role} />
          </>
        )
      }
    >
      {user ? (
        <div className="flex flex-col gap-7">
          <Who user={user} />
          <Filament user={user} />
          <Prints detail={detail} error={query.error} />
        </div>
      ) : query.error ? (
        <EmptyState art="error" size="s" title={query.error instanceof RequestError && query.error.status === 404 ? "Nobody with this code" : "They did not load"}>
          {query.error.message}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-4">
            <Skeleton className="size-[72px] flex-none rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3.5 w-1/3" />
            </div>
          </div>
          <Skeleton className="h-28" />
          <Skeleton className="h-40" />
        </div>
      )}
    </Drawer>
  );
}

function Who({ user }: { user: UserCard }) {
  return (
    <div className="flex items-center gap-4">
      <Face seed={user.avatar} size={64} />
      <div className="min-w-0 flex-1">
        <a href={`mailto:${user.email}`} className="break-all text-[0.95rem] text-text underline decoration-rule decoration-2 underline-offset-[3px] hover:decoration-link">
          {user.email}
        </a>
        <p className="mt-1 text-[0.86rem] text-quiet" title={longDate(user.joinedAt)}>
          Joined {relativeTime(user.joinedAt)}
        </p>
      </div>
    </div>
  );
}

/** The big bar, and for members the limit itself. */
function Filament({ user }: { user: UserCard }) {
  return (
    <section aria-label="Filament">
      <h3 className={`${SMALL_HEAD} mb-2`}>Filament</h3>
      <div className="px px-card flex flex-col gap-4 p-4 sm:p-5">
        <QuotaBar quota={user.quota} size="l" />
        <div className="border-t-2 border-dashed border-rule pt-4">
          {user.role === "member" ? (
            <LimitEditor user={user} />
          ) : (
            <p className="flex items-center gap-2 text-[0.92rem] text-quiet">
              <PixelIcon name="unlock" size={14} className="flex-none" />
              {NO_LIMIT[user.role]}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

type Doing = "save" | "off" | "default";

/**
 * Their limit in a box, with +50 g and +100 g to add to it. Confirm shows up
 * once the box differs from what is saved. Under it, quieter: take the limit
 * off for them, or put them back on the default.
 */
function LimitEditor({ user }: { user: UserCard }) {
  const q = user.quota;
  const saved = q.off ? null : q.limit;
  const start = saved ?? q.defaultLimit;
  const [draft, setDraft] = useState(start);
  // Saved (here or elsewhere), or another person: the box starts from what is saved.
  useEffect(() => setDraft(start), [start, user.code]);
  const set = useSetQuota();
  const toast = useToast();
  const [doing, setDoing] = useState<Doing | null>(null);
  const [asking, setAsking] = useState(false);
  const first = user.name.split(" ")[0];

  const send = (input: QuotaInput, what: Doing, done?: () => void) => {
    setDoing(what);
    set.mutate({ code: user.code, input }, { onSuccess: () => done?.(), onError: (error) => toast.oops(error), onSettled: () => setDoing(null) });
  };
  const busy = (what: Doing, word: string) => doing === what && word;
  const add = (g: number) => setDraft((d) => Math.min(MAX_GRAMS, d + g));
  const confirm = () => send({ grams: draft }, "save");
  const changed = saved != null && draft !== saved;
  const after = draft - q.used;

  const box = (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex items-end gap-1.5">
        <NumberField label="Limit in grams" hideLabel value={draft} onChange={setDraft} min={0} max={MAX_GRAMS} step={10} />
        <span aria-hidden className="pb-2.5 text-[0.92rem] font-semibold text-quiet">
          g
        </span>
      </div>
      <Button onClick={() => add(50)} aria-label="Add 50 grams">
        +50 g
      </Button>
      <Button onClick={() => add(100)} aria-label="Add 100 grams">
        +100 g
      </Button>
    </div>
  );

  const confirmRow = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button kind="main" icon="check" onClick={confirm} busy={busy("save", "Saving")} disabled={doing != null && doing !== "save"}>
        Confirm {gramsText(draft)}
      </Button>
      <span className={`tnum text-[0.86rem] font-semibold ${after < 0 ? "text-back-deep" : "text-quiet"}`}>{after < 0 ? `${gramsText(-after)} over` : `${gramsText(after)} left`}</span>
      {saved != null && (
        <Button kind="ghost" size="s" icon="undo" onClick={() => setDraft(saved)} className="ml-auto" disabled={doing != null}>
          Keep {gramsText(saved)}
        </Button>
      )}
    </div>
  );

  if (saved == null)
    return (
      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-2 text-[0.92rem] text-quiet">
          <PixelIcon name="unlock" size={14} className="flex-none" />
          No limit for {first}.
        </p>
        <div>
          <Button kind="main" icon="lock" onClick={() => send({ default: true }, "default")} busy={busy("default", "Adding")}>
            Add limit
          </Button>
        </div>
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-[0.86rem] font-semibold text-text">
        Their limit
        {q.custom ? <Tag tone="link">Set for them</Tag> : <Tag>Default</Tag>}
      </div>
      {box}
      <AnimatePresence initial={false}>
        {changed && (
          <motion.div key="confirm" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.16 }} className="-m-1.5 overflow-hidden p-1.5">
            {confirmRow}
          </motion.div>
        )}
      </AnimatePresence>
      <div className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-1 pt-1">
        <Button kind="danger" size="s" icon="unlock" onClick={() => setAsking(true)} disabled={doing != null}>
          Remove limit
        </Button>
        {q.custom && (
          <Button kind="ghost" size="s" icon="undo" onClick={() => send({ default: true }, "default")} busy={busy("default", "Saving")} disabled={doing != null && doing !== "default"}>
            Back to default ({gramsText(q.defaultLimit)})
          </Button>
        )}
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={`Remove ${first}'s limit?`}
        footer={
          <>
            <Button onClick={() => setAsking(false)} autoFocus>
              Keep it
            </Button>
            <Button kind="danger" icon="unlock" busy={busy("off", "Removing")} onClick={() => send({ off: true }, "off", () => setAsking(false))}>
              Remove limit
            </Button>
          </>
        }
      >
        <p className="text-[0.95rem] text-text">{first} can use as much filament as they like until you add a limit again.</p>
      </Dialog>
    </div>
  );
}

function Prints({ detail, error }: { detail: UserDetail | undefined; error: Error | null }) {
  const prints = detail ? [...detail.prints].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : null;
  return (
    <section aria-label="Prints">
      <h3 className={`${SMALL_HEAD} mb-2 flex items-center gap-2`}>
        Prints
        {prints && <span className="tnum normal-case tracking-normal">{prints.length}</span>}
      </h3>
      {!prints ? (
        error ? (
          <EmptyState art="error" size="s" title="Their prints did not load">
            {error.message}
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        )
      ) : prints.length === 0 ? (
        <div className="px px-card">
          <EmptyState art="no-prints" size="s" title="No prints yet" />
        </div>
      ) : (
        <ul className="px px-card divide-y-2 divide-dashed divide-rule/70">
          {prints.map((p) => (
            <PrintRow key={p.code} print={p} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PrintRow({ print: p }: { print: UserPrint }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <Link
          to={`/prints?status=all&job=${encodeURIComponent(p.code)}`}
          className={`block truncate text-[0.94rem] font-semibold underline decoration-transparent decoration-2 underline-offset-[3px] hover:decoration-link ${p.counted ? "text-text" : "text-quiet"}`}
        >
          {p.title}
        </Link>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8rem] text-quiet">
          <IdChip code={p.code} />
          <JobBadge status={p.status} size="s" />
          <span title={longDate(p.createdAt)}>{relativeTime(p.createdAt)}</span>
        </div>
      </div>
      <div className="flex-none text-right">
        {!p.counted ? (
          <Tag>not counted</Tag>
        ) : p.grams == null ? (
          <span className="text-[0.84rem] italic text-faint">weighing…</span>
        ) : (
          <span className="font-mono text-[0.9rem] font-medium text-text">{gramsText(p.grams)}</span>
        )}
      </div>
    </li>
  );
}
