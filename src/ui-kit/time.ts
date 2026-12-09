import { useEffect, useState } from "react";

const MINUTE = 60_000;

const clock = (date: Date): string =>
    date.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    });

/** "Today, 11:02", "Yesterday, 18:20", "Dec 3, 16:08", "Dec 3, 2025"; "" when there is no time. */
export function formatWhen(
    time: string | number | undefined,
    now = Date.now(),
): string {
    if (time === undefined || time === "") return "";
    const date = new Date(time);
    if (isNaN(date.getTime())) return "";
    const day = (back: number) => {
        const d = new Date(now);
        d.setDate(d.getDate() - back);
        return d.toDateString();
    };
    if (date.toDateString() === day(0)) return `Today, ${clock(date)}`;
    if (date.toDateString() === day(1)) return `Yesterday, ${clock(date)}`;
    const named = { month: "short", day: "numeric" } as const;
    return date.getFullYear() === new Date(now).getFullYear()
        ? `${date.toLocaleDateString("en-US", named)}, ${clock(date)}`
        : date.toLocaleDateString("en-US", { ...named, year: "numeric" });
}

/** As `formatWhen`, but "Just now" and "12 min ago" within the last hour. */
export function formatAgo(
    time: string | number | undefined,
    now = Date.now(),
): string {
    if (time === undefined || time === "") return "";
    const minutes = Math.floor((now - new Date(time).getTime()) / MINUTE);
    // A clock that is a little behind has not seen the future.
    if (minutes === 0 || minutes === -1) return "Just now";
    if (minutes > 0 && minutes < 60) return `${minutes} min ago`;
    return formatWhen(time, now);
}

/** A time from above, inside a sentence: "Synced yesterday, 18:20". */
export function midSentence(when: string): string {
    return when.replace(/^(?:Today|Yesterday|Just)/, (word) =>
        word.toLowerCase(),
    );
}

/** The time now, for texts like "12 min ago": new every half minute. */
export function useNow(): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), MINUTE / 2);
        return () => window.clearInterval(timer);
    }, []);
    return now;
}
