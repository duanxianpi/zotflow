/** Where and as whom ZotFlow reads attachment files from a WebDAV server. */
export interface WebDavCredentials {
    /** The folder that holds Zotero's `<key>.zip` files. */
    url: string;
    user: string;
    password: string;
}
