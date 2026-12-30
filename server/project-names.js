// The names that code folders keep closed. Shared by the project tools and
// by the saved history, which runs in a worker.
export const privateName=/^(?:certificates|secrets?|credentials?|tokens?|passwords?|account-secrets|id_rsa|id_ed25519)(?:\.|$)/i;
export const closed=/^(?:node_modules|vendor|coverage|target|venv|__pycache__|appdata|windows|program files(?: \(x86\))?|programdata|system volume information)(?:\.|$)/i;
export const blocked={test:name=>privateName.test(name)||closed.test(name)};
// Build output can be opened by name. A general listing or search skips it.
export const generated=/^(?:dist|build|out)$/i;
export const format=/\.(?:[cm]?[jt]sx?|vue|svelte|json|jsonl|ndjson|csv|tsv|log|css|less|scss|html?|md|txt|rst|xml|yaml|yml|toml|py|rb|rs|go|php|java|kt|swift|c|cpp|h|hpp|cs|sql|sh|ps1|dart|lua|graphql|prisma|gradle)$/i;
export const validPart=part=>typeof part==='string' && /^[\p{L}\p{N}_@()\-+[\]][\p{L}\p{N} _@.\-+()[\]]{0,149}$/u.test(part)
  && !/[ .]$/.test(part) && !blocked.test(part) && !/^(?:aux|prn|con|nul|com\d|lpt\d)\s*(?:\.|$)/i.test(part);

// Copies of files are kept only when the name does not point to a key or a
// password. This is stricter than reading, because a copy outlives the file.
const keyFile=/\.(?:pem|key|pfx|p12|jks|keystore|kdbx|ppk|gpg|asc|ovpn|rdp|cer|crt|der|env)$|^id_[a-z0-9]+(?:\.pub)?$/i;
const word=/(?:^|[^a-z])(?:secrets?|credentials?|passwords?|passwd|tokens?|api[-_ ]?keys?|private[-_ ]?keys?|access[-_ ]?keys?|service[-_ ]?accounts?)(?:[^a-z]|$)/i;
const plain=/(?:^[^.]+|\.(?:json|jsonl|ya?ml|toml|ini|cfg|conf|config|properties|xml|txt|csv|tsv|log|md|bak|old))$/i;
export const holdsCredentials=name=>privateName.test(name) || keyFile.test(name) || plain.test(name) && word.test(name.replace(/([a-z])([A-Z])/g,'$1_$2'));
