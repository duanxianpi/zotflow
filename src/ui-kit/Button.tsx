import React from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";

type ButtonProps = Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "type" | "className"
>;

/** A button on a page. `main`: the one thing the page is for. */
export const Button: React.FC<
    ButtonProps & { icon?: string; main?: boolean }
> = ({ icon, main = false, children, ...rest }) => (
    <button
        type="button"
        className={`zotflow-btn ${main ? "is-main" : ""}`}
        {...rest}
    >
        {icon !== undefined && <ObsidianIcon icon={icon} />}
        {children}
    </button>
);

/** A button that is only an icon; `label` says what it does. */
export const IconButton: React.FC<
    Omit<ButtonProps, "children"> & { icon: string; label: string }
> = ({ icon, label, ...rest }) => (
    <button
        type="button"
        className="zotflow-icon-btn"
        aria-label={label}
        {...rest}
    >
        <ObsidianIcon icon={icon} />
    </button>
);
