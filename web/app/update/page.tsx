"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import { errorMessage, startConversation } from "@/lib/actions";
import { readStore, writeStore } from "@/lib/store";
import { Screen, TopBar } from "@/components/Chrome";

// Opened by the button on the study hubs' front page. The task text is fixed here on purpose: a link can start this one
// task and nothing else. It starts by itself only when the visit comes from that front page, and not twice within an hour;
// any other link to this page needs a tap.
const TASK =
  "Update the study hubs. Use the update-study-hubs skill: check every course for new lectures, labs, seminars and notes, " +
  "add what is new to the right websites, check them, publish them, and tell me what you added.";
const LAST = "cr:update-hubs";
const HOUR = 60 * 60 * 1000;
const FRONT = "https://lensu-alex.github.io/";
// The same front page, served by the owner's laptop.
const LOCAL = "http://localhost:8640/";

type Last = { at: number; id: string };

export default function UpdatePage() {
  const router = useRouter();
  const began = useRef(false);
  const [last, setLast] = useState<Last | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const conversation = await startConversation(getSupabase(), TASK, null);
      writeStore(LAST, { at: Date.now(), id: conversation.id });
      router.replace(`/c/${conversation.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  useEffect(() => {
    // Effects run twice in development; the task must start once.
    if (began.current) return;
    began.current = true;
    if (new URLSearchParams(window.location.search).has("setup")) {
      window.location.replace(`${FRONT}#me=${window.location.host}`);
      return;
    }
    const before = readStore<Last | null>(LAST, null);
    if (before && Date.now() - before.at < HOUR) setLast(before);
    else if ([FRONT, LOCAL].some((from) => document.referrer.startsWith(from))) void start();
    else setAsking(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Screen>
      <TopBar
        title="Study Hubs"
        left={
          <Link href="/" className="bar-button glass" scroll={false}>
            Tasks
          </Link>
        }
      />
      <main className="content content-bar">
        <div className="group">
          <div className="cell">
            <div className="cell-body">
              <span className="cell-title" style={{ whiteSpace: "normal" }}>
                {error ? "The update did not start" : last && !busy ? "An update started less than an hour ago" : asking && !busy ? "Check every course for new lessons and update the websites?" : "Starting the update…"}
              </span>
            </div>
          </div>
          {last && !busy ? (
            <Link href={`/c/${last.id}`} className="cell cell-link">
              <div className="cell-body">
                <span className="cell-title">Open that task</span>
              </div>
            </Link>
          ) : null}
          {error || ((last || asking) && !busy) ? (
            <button type="button" className="cell cell-link" onClick={() => void start()}>
              <div className="cell-body">
                <span className="cell-title">{error ? "Try again" : last ? "Start another one" : "Start the update"}</span>
              </div>
            </button>
          ) : null}
        </div>
        {error ? (
          <p className="group-footer form-error" role="alert">
            {error}
          </p>
        ) : null}
      </main>
    </Screen>
  );
}
