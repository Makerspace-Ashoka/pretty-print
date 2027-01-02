import { useEffect, useState } from "react";

import { useMe } from "@client/lib/api";
import { QuotaBar } from "@client/ui/quota-bar";
import { Page } from "@client/ui/shell";

import { Composer } from "./composer";
import { MyPrints } from "./my-prints";
import { Stay } from "./stay";

/**
 * Print: send a new print on the left (the wider side, as it holds a 3D
 * view), follow your prints on the right. New print stays put while the prints
 * scroll. On phones the two stack, New print first.
 */
export default function PrintPage() {
  // The print just sent, marked in My prints for a little while.
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => setFresh(null), 12_000);
    return () => clearTimeout(t);
  }, [fresh]);
  // Members: their filament, with what is about to be sent drawn on the end.
  const quota = useMe().data?.quota ?? null;
  const [grams, setGrams] = useState(0);

  return (
    <Page
      title="Print"
      lead="Send your files to the makerspace printers, then follow them here."
      scene="print"
      actions={
        quota && (
          <div className="w-[min(19rem,calc(100vw-2.5rem))]">
            <div className="mb-1.5 text-[0.8rem] font-semibold uppercase tracking-[0.08em] text-quiet">Your filament</div>
            <QuotaBar quota={quota} size="l" adding={grams > 0 ? grams : null} />
          </div>
        )
      }
    >
      <div className="grid items-start gap-x-8 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Stay>
          <Composer onSent={(job) => setFresh(job.code)} onGrams={quota ? setGrams : undefined} />
        </Stay>
        <MyPrints fresh={fresh} />
      </div>
    </Page>
  );
}
