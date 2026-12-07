// What ZotFlow can put in front of the user without being asked: every
// notice, confirmation and other dialog, read from the source with the
// TypeScript compiler. For the UI review (`npm run live:ui`) and its test: a
// notice or a confirmation needs no example and no list to be found here.
//
// A notice is a call of `notify(type, message, link?)`, or an object
// `{ type, message }` made where a notice is expected. Its message is
// followed through conditions, constants, parameters and functions to every
// text it can have; what only a run knows becomes a placeholder: {username}.
// A confirmation is a call of `confirmDialog(app, { title, message, action })`
// (src/ui-kit/confirm.ts), read the same way, but listed once per call.

import { relative, resolve, sep } from "node:path";

import ts from "typescript";

const NOTICE_TYPES = new Set(["info", "success", "warning", "error"]);
/** Above this, the parts of a text are no longer combined with each other. */
const MAX_TEXTS = 24;
const MAX_DEPTH = 8;

/**
 * @typedef {object} NoticeText
 * @property {string} type
 * @property {string} message  Placeholders are in braces: "Verified as {username}."
 * @property {{ text: string, href: string }} [link]
 * @property {string[]} places  Where it is shown: "modules/sync/main/notices.ts:27", from src/.
 */

/**
 * @typedef {object} ConfirmationText
 * @property {string} title
 * @property {string} message
 * @property {string} action
 * @property {boolean} destructive
 * @property {string[]} places
 */

/** Makes the confirmations: each is found where it is asked for. */
const CONFIRM_FILE = "ui-kit/confirm.ts";

/** A placeholder only: nothing of the text is known. */
export function isUnknown(message) {
    return message.replace(/\{[^{}]*\}/g, "").trim() === "";
}

/**
 * Read every notice and dialog of the sources.
 *
 * @param {string} srcDir
 * @returns {{ notices: NoticeText[], confirmations: ConfirmationText[], dialogs: string[] }} `dialogs`: the files that define a modal or fill one of Obsidian's.
 */
export function scanUi(srcDir) {
    srcDir = resolve(srcDir);
    const program = ts.createProgram(
        ts.sys.readDirectory(srcDir, [".ts", ".tsx"]),
        {
            baseUrl: srcDir,
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            jsx: ts.JsxEmit.ReactJSX,
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            types: [],
        },
    );
    const checker = program.getTypeChecker();
    const root = srcDir.split(sep).join("/") + "/";
    const sources = program
        .getSourceFiles()
        .filter((s) => s.fileName.startsWith(root))
        .sort((a, b) => (a.fileName < b.fileName ? -1 : 1));
    const pathOf = (source) =>
        relative(root, source.fileName).split(sep).join("/");

    const visitAll = (visit) => {
        const walk = (node) => {
            visit(node);
            ts.forEachChild(node, walk);
        };
        sources.forEach(walk);
    };

    /** The calls of each function, for the values its parameters get. */
    const callsOf = new Map();
    visitAll((node) => {
        if (!ts.isCallExpression(node)) return;
        const declaration = checker.getResolvedSignature(node)?.declaration;
        if (declaration === undefined) return;
        if (!callsOf.has(declaration)) callsOf.set(declaration, []);
        callsOf.get(declaration).push(node);
    });

    const symbolOf = (node) => {
        let symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
            symbol = checker.getAliasedSymbol(symbol);
        }
        return symbol;
    };
    const ours = (node) => node.getSourceFile().fileName.startsWith(root);
    const placeholder = (node) => {
        if (ts.isPropertyAccessExpression(node)) return [`{${node.name.text}}`];
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            // `errorMessage(error)`: name what it is about.
            if (
                node.arguments.length === 1 &&
                ts.isIdentifier(node.arguments[0])
            ) {
                return [`{${node.arguments[0].text}}`];
            }
            return [
                `{${ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText()}}`,
            ];
        }
        return [
            `{${node
                .getText()
                .replace(/[{}\s]+/g, " ")
                .trim()}}`,
        ];
    };
    const unique = (texts) => [...new Set(texts)];
    const concat = (heads, tails) =>
        unique(
            heads.length * tails.length <= MAX_TEXTS
                ? heads.flatMap((head) => tails.map((tail) => head + tail))
                : // Too many combinations: show every part once.
                  Array.from(
                      { length: Math.max(heads.length, tails.length) },
                      (_, i) =>
                          heads[i % heads.length] + tails[i % tails.length],
                  ),
        );

    /** What a function can return; nested functions are not part of it. */
    const returnsOf = (fn) => {
        if (!fn.body) return [];
        if (!ts.isBlock(fn.body)) return [fn.body];
        const found = [];
        const walk = (node) => {
            if (ts.isFunctionLike(node)) return;
            if (ts.isReturnStatement(node) && node.expression) {
                found.push(node.expression);
            }
            ts.forEachChild(node, walk);
        };
        walk(fn.body);
        return found;
    };

    /**
     * Every text `node` can have. `given`: the arguments of the calls
     * followed to get here, by parameter.
     */
    const textsOf = (node, given = new Map(), depth = 0) => {
        if (depth > MAX_DEPTH) return placeholder(node);
        const follow = (next, args = given) => textsOf(next, args, depth + 1);
        if (ts.isStringLiteralLike(node)) return [node.text];
        if (
            ts.isParenthesizedExpression(node) ||
            ts.isAsExpression(node) ||
            ts.isSatisfiesExpression(node) ||
            ts.isNonNullExpression(node) ||
            ts.isAwaitExpression(node)
        ) {
            return textsOf(node.expression, given, depth);
        }
        if (ts.isTemplateExpression(node)) {
            return node.templateSpans.reduce(
                (texts, span) =>
                    concat(concat(texts, follow(span.expression)), [
                        span.literal.text,
                    ]),
                [node.head.text],
            );
        }
        if (ts.isConditionalExpression(node)) {
            return unique([
                ...follow(node.whenTrue),
                ...follow(node.whenFalse),
            ]);
        }
        if (ts.isBinaryExpression(node)) {
            switch (node.operatorToken.kind) {
                case ts.SyntaxKind.PlusToken:
                    return concat(follow(node.left), follow(node.right));
                case ts.SyntaxKind.QuestionQuestionToken:
                case ts.SyntaxKind.BarBarToken:
                    return unique([
                        ...follow(node.left),
                        ...follow(node.right),
                    ]);
            }
            return placeholder(node);
        }
        if (ts.isCallExpression(node)) {
            const fn = checker.getResolvedSignature(node)?.declaration;
            if (fn === undefined || !ours(fn)) return placeholder(node);
            const args = new Map(given);
            fn.parameters?.forEach((parameter, i) => {
                const value = node.arguments[i];
                if (value) args.set(parameter, { value, given });
            });
            const texts = returnsOf(fn).flatMap((r) => follow(r, args));
            // Nothing of our own words in it: name the function instead.
            return texts.length === 0 || texts.every(isUnknown)
                ? placeholder(node)
                : unique(texts);
        }
        if (ts.isElementAccessExpression(node)) {
            // `LABELS[kind]`: any of the labels.
            const labels = symbolOf(node.expression)?.valueDeclaration
                ?.initializer;
            return labels &&
                ts.isObjectLiteralExpression(labels) &&
                labels.properties.every(ts.isPropertyAssignment)
                ? unique(
                      labels.properties.flatMap((p) => follow(p.initializer)),
                  )
                : placeholder(node);
        }
        if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
            const declaration = symbolOf(node)?.valueDeclaration;
            if (declaration === undefined || !ours(declaration)) {
                return placeholder(node);
            }
            if (ts.isParameter(declaration)) {
                const arg = given.get(declaration);
                const texts = arg
                    ? follow(arg.value, arg.given)
                    : (callsOf.get(declaration.parent) ?? []).flatMap(
                          (call) => {
                              const value =
                                  call.arguments[
                                      declaration.parent.parameters.indexOf(
                                          declaration,
                                      )
                                  ];
                              return value ? follow(value, new Map()) : [];
                          },
                      );
                return texts.length === 0 || texts.every(isUnknown)
                    ? placeholder(node)
                    : unique(texts);
            }
            if (
                (ts.isVariableDeclaration(declaration) ||
                    ts.isPropertyAssignment(declaration) ||
                    ts.isPropertyDeclaration(declaration)) &&
                declaration.initializer &&
                ts.isExpression(declaration.initializer)
            ) {
                const texts = follow(declaration.initializer);
                return texts.every(isUnknown) ? placeholder(node) : texts;
            }
        }
        return placeholder(node);
    };

    /** The notice types a value can have; null if it is no notice type. */
    const typesOf = (type) => {
        const parts = type.isUnion() ? type.types : [type];
        return parts.length > 0 &&
            parts.every((t) => t.isStringLiteral() && NOTICE_TYPES.has(t.value))
            ? parts.map((t) => t.value)
            : null;
    };
    const property = (type, name, at) => {
        const symbol = type.getProperty(name);
        return symbol && checker.getTypeOfSymbolAtLocation(symbol, at);
    };
    /** The value `name` has in an object literal, if it is written out. */
    const field = (object, name) =>
        object &&
        ts.isObjectLiteralExpression(object) &&
        object.properties.find(
            (p) => ts.isPropertyAssignment(p) && p.name.text === name,
        )?.initializer;
    /** `{ text, href }` where the source has one, directly or as a constant. */
    const linkOf = (node) => {
        if (node === undefined) return undefined;
        const literal = ts.isObjectLiteralExpression(node)
            ? node
            : symbolOf(node)?.valueDeclaration?.initializer;
        const value = (name) => {
            const found = field(literal, name);
            return found ? textsOf(found)[0] : `{${name}}`;
        };
        return { text: value("text"), href: value("href") };
    };

    /** Whether a class is Obsidian's Modal or extends it, at any distance. */
    const isModal = (type) =>
        (type.symbol?.name === "Modal" &&
            !type.symbol.declarations?.some(ours)) ||
        // `SuggestModal<string>` has its base types on the generic class.
        ((type.target ?? type).getBaseTypes() ?? []).some(isModal);

    /** What is shown, by its content: the same may be shown in several places. */
    const notices = new Map();
    const confirmations = new Map();
    const dialogs = new Set();
    const addTo = (found, node, content) => {
        const source = node.getSourceFile();
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        const key = JSON.stringify(content);
        if (!found.has(key)) found.set(key, { ...content, places: [] });
        found.get(key).places.push(`${pathOf(source)}:${line + 1}`);
    };
    const addNotice = (node, typeNode, messageNode, linkNode) => {
        const link = linkOf(linkNode);
        for (const type of typesOf(checker.getTypeAtLocation(typeNode)) ?? []) {
            for (const message of textsOf(messageNode)) {
                addTo(notices, node, { type, message, ...(link && { link }) });
            }
        }
    };
    /** One entry per call, with the longest of each text: one case is enough to look at. */
    const addConfirmation = (node) => {
        const options = node.arguments[1];
        const text = (name) => {
            const value = field(options, name);
            return (value ? textsOf(value) : [`{${name}}`]).reduce((a, b) =>
                b.length > a.length ? b : a,
            );
        };
        addTo(confirmations, node, {
            title: text("title"),
            message: text("message"),
            action: text("action"),
            destructive:
                field(options, "destructive")?.kind ===
                ts.SyntaxKind.TrueKeyword,
        });
    };
    const isConfirmation = (node) => {
        const made = checker.getResolvedSignature(node)?.declaration;
        return made && pathOf(made.getSourceFile()) === CONFIRM_FILE;
    };
    /** `x` when `node` is `x.<name>`. */
    const ownerOf = (node, name) =>
        ts.isPropertyAccessExpression(node) && node.name.text === name
            ? symbolOf(node.expression)
            : undefined;

    visitAll((node) => {
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "notify" &&
            node.arguments.length >= 2
        ) {
            const [type, message, link] = node.arguments;
            // `notify(notice.type, notice.message)` passes on an object that
            // is found where it is made.
            const passedOn = ownerOf(type, "type");
            if (passedOn && passedOn === ownerOf(message, "message")) return;
            addNotice(node, type, message, link);
        } else if (ts.isCallExpression(node) && isConfirmation(node)) {
            addConfirmation(node);
        } else if (ts.isObjectLiteralExpression(node)) {
            const expected = checker.getContextualType(node);
            const type = expected && property(expected, "type", node);
            if (!type || !property(expected, "message", node)) return;
            if (typesOf(type) === null) return;
            const message = field(node, "message");
            if (field(node, "type") && message) {
                addNotice(
                    node,
                    field(node, "type"),
                    message,
                    field(node, "link"),
                );
            }
        } else if (
            (ts.isClassLike(node) &&
                !node.modifiers?.some(
                    (m) => m.kind === ts.SyntaxKind.AbstractKeyword,
                ) &&
                isModal(checker.getTypeAtLocation(node))) ||
            (ts.isNewExpression(node) &&
                symbolOf(node.expression)?.declarations?.some(ours) === false &&
                isModal(checker.getTypeAtLocation(node)))
        ) {
            dialogs.add(pathOf(node.getSourceFile()));
        }
    });

    dialogs.delete(CONFIRM_FILE);
    return {
        notices: [...notices.values()],
        confirmations: [...confirmations.values()],
        dialogs: [...dialogs].sort(),
    };
}
