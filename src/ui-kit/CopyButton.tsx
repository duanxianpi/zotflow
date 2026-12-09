import React, { useEffect, useRef, useState } from "react";

import { Button, IconButton } from "ui-kit/Button";

/** Copies a text; for two seconds, `result` says whether that worked. */
function useCopy(text: () => string): {
    copy: () => void;
    result: "copied" | "failed" | undefined;
} {
    const [result, setResult] = useState<"copied" | "failed">();
    const timer = useRef<number>();
    useEffect(() => () => window.clearTimeout(timer.current), []);
    const show = (what: "copied" | "failed") => {
        setResult(what);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setResult(undefined), 2000);
    };
    return {
        copy: () => {
            navigator.clipboard.writeText(text()).then(
                () => show("copied"),
                () => show("failed"),
            );
        },
        result,
    };
}

const RESULT = {
    copied: { icon: "check", label: "Copied" },
    failed: { icon: "x", label: "Could not copy" },
};

/** Copies `text()`, and says on itself whether that worked. */
export const CopyButton: React.FC<{
    text: () => string;
    disabled?: boolean;
    children: string;
}> = ({ text, disabled, children }) => {
    const { copy, result } = useCopy(text);
    return (
        <Button disabled={disabled} onClick={copy}>
            {result ? RESULT[result].label : children}
        </Button>
    );
};

/** The same as an icon, in the corner of what it copies. */
export const CopyIconButton: React.FC<{
    text: () => string;
    label: string;
}> = ({ text, label }) => {
    const { copy, result } = useCopy(text);
    return (
        <IconButton
            {...(result ? RESULT[result] : { icon: "copy", label })}
            onClick={copy}
        />
    );
};
