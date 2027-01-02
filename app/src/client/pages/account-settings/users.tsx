import { AnimatePresence } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";

import type { Role, UserCard as UserCardData } from "@shared/api";
import { isOver } from "@shared/quota";
import { useUsers } from "@client/lib/api";
import { Button, ButtonLink } from "@client/ui/button";
import { SearchField } from "@client/ui/fields";
import { PixelIcon } from "@client/ui/pixel/icons";
import { EmptyState } from "@client/ui/scene/empty-state";
import { Card, PageHeader } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";

import { UserCard, UserCardSkeleton } from "./user-card";
import { UserPanel } from "./user-panel";

/*
 * Everyone who has signed in, as cards: who they are, their role and how
 * much filament they have used. Find someone by name, email or code, narrow
 * to one role, or to those over their limit. A card opens their panel; the
 * open one is kept in the address bar (?user=U-7K3Q), so it survives a reload.
 */

type Filter = "all" | Role;

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "all", label: "All" },
  { value: "member", label: "Members" },
  { value: "maker", label: "Makers" },
  { value: "admin", label: "Admins" },
];

const NONE_OF: Record<Role, string> = { member: "No members", maker: "No makers yet", admin: "No admins" };

/** What is typed, a moment after typing stops. */
function useSettled(value: string, wait = 220) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(t);
  }, [value, wait]);
  return settled;
}

/** The person whose panel is open, in the address bar. Keeps the page Settings was opened from (the location's state). */
function useOpenUser() {
  const [sp, setSp] = useSearchParams();
  const where = useLocation();
  const code = sp.get("user");
  const set = useCallback(
    (next: string | null) =>
      setSp(
        (prev) => {
          const out = new URLSearchParams(prev);
          if (next) out.set("user", next);
          else out.delete("user");
          return out;
        },
        { replace: true, state: where.state },
      ),
    [setSp, where.state],
  );
  return [code, set] as const;
}

export default function Users() {
  const [text, setText] = useState("");
  const q = useSettled(text.trim());
  const [filter, setFilter] = useState<Filter>("all");
  const [onlyOver, setOnlyOver] = useState(false);
  // Every role at once, so the tabs can count and switch without a wait.
  const users = useUsers({ q, role: null });
  const [open, setOpen] = useOpenUser();

  const all = useMemo(() => users.data?.users ?? [], [users.data]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: all.length, member: 0, maker: 0, admin: 0 };
    for (const u of all) c[u.role] += 1;
    return c;
  }, [all]);
  const inRole = filter === "all" ? all : all.filter((u) => u.role === filter);
  const overCount = inRole.filter((u) => isOver(u.quota)).length;
  const shown = onlyOver ? inRole.filter((u) => isOver(u.quota)) : inRole;
  // Nobody over any more (a limit was raised): the toggle goes with them.
  useEffect(() => {
    if (onlyOver && users.data && overCount === 0) setOnlyOver(false);
  }, [onlyOver, overCount, users.data]);

  const seed: UserCardData | undefined = open ? all.find((u) => u.code === open) : undefined;
  const clear = () => {
    setText("");
    setFilter("all");
    setOnlyOver(false);
  };

  return (
    <div>
      <PageHeader
        title="Users"
        lead="Everyone who has signed in, and the filament they have used."
        actions={
          users.data?.consoleUrl && (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[0.84rem] text-faint">Roles are set in Zitadel</span>
              <ButtonLink href={users.data.consoleUrl} target="_blank" size="s" trail="external">
                Open Zitadel
              </ButtonLink>
            </span>
          )
        }
      />

      <div className="mb-5 flex flex-col gap-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <SearchField value={text} onChange={setText} placeholder="Name, email or U- code" label="Find someone" className="lg:max-w-[20rem] lg:flex-1" />
          <Tabs label="Role" size="s" value={filter} onChange={setFilter} scroll className="max-w-full self-start lg:self-auto" items={FILTERS.map((f) => ({ value: f.value, label: f.label, count: users.data ? counts[f.value] : undefined }))} />
        </div>
        {(overCount > 0 || onlyOver) && (
          <button
            type="button"
            onClick={() => setOnlyOver((o) => !o)}
            aria-pressed={onlyOver}
            className={`wiggle-on-hover flex w-fit items-center gap-1.5 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2 py-1 text-[0.86rem] font-semibold transition-colors ${
              onlyOver ? "px bg-back-wash text-back-deep [--px-c:var(--color-back)] [--px-r:7px]" : "text-back-deep hover:bg-back-wash"
            }`}
          >
            <PixelIcon name={onlyOver ? "check" : "warning"} size={14} weight={2.6} className="wiggle" />
            <span className="tnum">
              {overCount} over their limit
            </span>
            {onlyOver && <PixelIcon name="x" size={12} className="ml-0.5 opacity-70" />}
          </button>
        )}
      </div>

      {users.isPending ? (
        <div aria-hidden className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-4">
          {Array.from({ length: 6 }, (_, i) => (
            <UserCardSkeleton key={i} />
          ))}
        </div>
      ) : users.error ? (
        <Card className="p-6">
          <EmptyState
            art="error"
            title="Users did not load"
            action={
              <Button icon="refresh" onClick={() => void users.refetch()} busy={users.isFetching && "Trying"}>
                Try again
              </Button>
            }
          >
            {users.error.message}
          </EmptyState>
        </Card>
      ) : shown.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            art="no-results"
            title={q ? "Nobody by that name" : filter === "all" ? "Nobody has signed in yet" : NONE_OF[filter]}
            action={
              (q || filter !== "all") && (
                <Button kind="ghost" icon="x" onClick={clear}>
                  {q ? "Clear search" : "Show everyone"}
                </Button>
              )
            }
          >
            {q ? "Try part of a name, an email, or a code like U-7K3Q." : null}
          </EmptyState>
        </Card>
      ) : (
        <div aria-busy={users.isFetching || undefined} className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-4">
          <AnimatePresence mode="popLayout">
            {shown.map((user, i) => (
              <UserCard key={user.id} user={user} index={i} open={user.code === open} onOpen={() => setOpen(user.code)} />
            ))}
          </AnimatePresence>
        </div>
      )}

      <UserPanel code={open} seed={seed} onClose={() => setOpen(null)} />
    </div>
  );
}
