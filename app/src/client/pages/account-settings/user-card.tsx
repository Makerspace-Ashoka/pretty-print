import { motion } from "motion/react";

import type { UserCard as UserCardData } from "@shared/api";
import { isOver } from "@shared/quota";
import { IdChip } from "@client/ui/badge";
import { Creature } from "@client/ui/creature";
import { QuotaBar } from "@client/ui/quota-bar";
import { Skeleton } from "@client/ui/surface";

import { RoleTag } from "./role-words";

/** Someone's creature in a little round frame. Pink behind it when they are over their limit. */
export function Face({ seed, size = 36, over = false }: { seed: string; size?: number; over?: boolean }) {
  const box = size + 8;
  return (
    <span
      className={`grid size-(--box) flex-none place-items-center rounded-full shadow-[0_0_0_1.5px_var(--color-ink)] ${over ? "bg-back-wash" : "bg-flame-wash"}`}
      style={{ ["--box" as string]: `${box}px` }}
    >
      <Creature seed={seed} size={size} still />
    </span>
  );
}

/**
 * One person on the Users page: who they are, their role and code, and how
 * much filament they have used. The whole card opens their panel.
 */
export function UserCard({ user, open, index, onOpen }: { user: UserCardData; open: boolean; index: number; onOpen: () => void }) {
  const over = isOver(user.quota);
  return (
    // Straight in the grid (no list item around it), so neighbouring cards take turns with their corners.
    // Only opacity is animated: the card's own hover lift is a CSS transform.
    <motion.button
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, delay: Math.min(index, 14) * 0.02 }}
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className={`px px-card px-card-hover flex h-full w-full min-w-0 flex-col gap-3.5 p-4 text-left outline-none focus-visible:[--px-c:var(--color-link)] focus-visible:[--px-d:6px] ${
        open ? "[--px-d:6px] [--px-dc:var(--color-flame)]" : over ? "[--px-dc:color-mix(in_srgb,var(--color-back)_60%,var(--color-drop))]" : ""
      }`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <Face seed={user.avatar} size={34} over={over} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[0.96rem] font-semibold text-text">{user.name}</span>
            {user.role !== "member" && <RoleTag role={user.role} />}
          </span>
          <span className="mt-1 flex min-w-0 items-center gap-2 text-[0.82rem] text-quiet">
            <IdChip code={user.code} copy={false} className="flex-none" />
            <span aria-hidden className="text-faint">
              ·
            </span>
            <span className="min-w-0 truncate" title={user.email}>
              {user.email}
            </span>
          </span>
        </span>
      </span>
      <span className="mt-auto block w-full border-t-2 border-dashed border-rule pt-3">
        <QuotaBar quota={user.quota} size="m" />
      </span>
    </motion.button>
  );
}

/** Pencil cards while the list loads. */
export function UserCardSkeleton() {
  return (
    <div className="px px-card flex flex-col gap-3.5 p-4">
      <span className="flex items-center gap-3">
        <Skeleton className="size-[42px] flex-none rounded-full" />
        <span className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-3.5 w-2/3" />
          <Skeleton className="h-3 w-5/6" />
        </span>
      </span>
      <span className="flex flex-col gap-2 border-t-2 border-dashed border-rule pt-3">
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-[12px] w-full" />
      </span>
    </div>
  );
}
