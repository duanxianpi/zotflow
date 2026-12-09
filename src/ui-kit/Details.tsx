import React from "react";

import { CopyIconButton } from "ui-kit/CopyButton";

/** More about a row, below it, with a way to copy it all for a bug report. */
export const Details: React.FC<
    React.PropsWithChildren<{
        /** What the button copies; it may be more than what shows. */
        copy: () => string;
        /** What the button does: "Copy this entry". */
        label: string;
    }>
> = ({ copy, label, children }) => (
    <div className="zotflow-details">
        <CopyIconButton text={copy} label={label} />
        <div className="zotflow-details-text">{children}</div>
    </div>
);
