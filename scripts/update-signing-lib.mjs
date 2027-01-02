// What the owner's two commands share (scripts/update-key.mjs, scripts/sign-release.mjs): reading a passphrase without showing
// it, the key file, and the refusals that keep a private key off build servers and out of repositories.
// The note's form and its check are the app's own (electron/src/main/updateCheck.js): one definition for both sides.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { text as readAll } from 'node:stream/consumers'
import { hashFile, noteLines } from '../electron/src/main/updateCheck.js'

/** A passphrase shorter than this is refused. */
export const PASSPHRASE_MIN = 8

/** Stops the command with a plain sentence. */
export class Refused extends Error {}

/** A private key has no business on a build server. */
export function refuseOnBuildServer () {
  if (process.env.CI || process.env.GITHUB_ACTIONS) throw new Refused('This is a build server (CI is set). The private key stays on your own computer: run this there.')
}

/** The repository a path lies in (the nearest folder above it that has `.git`), or null. */
export function repositoryOf (target) {
  let dir = path.resolve(target)
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/**
 * Whether a repository has ever been used: it has a commit, a branch or tag of any kind, or somewhere to push to. A folder
 * that only had "git init" run in it once (a home folder, by accident) has none of these, and nothing in it can be pushed
 * anywhere until that changes. Anything this cannot read counts as in use.
 */
export function repositoryInUse (repository) {
  const git = path.join(repository, '.git')
  try {
    if (!statSync(git).isDirectory()) return true // a linked work tree or a submodule: part of a real repository
    if (/^\s*\[\s*remote\b/m.test(readFileSync(path.join(git, 'config'), 'utf8'))) return true
    if (existsSync(path.join(git, 'packed-refs')) && /^[0-9a-f]{40}/m.test(readFileSync(path.join(git, 'packed-refs'), 'utf8'))) return true
    const anyFile = (dir) => existsSync(dir) && readdirSync(dir, { withFileTypes: true }).some((entry) => entry.isDirectory() ? anyFile(path.join(dir, entry.name)) : true)
    return anyFile(path.join(git, 'refs'))
  } catch {
    return true
  }
}

/**
 * A key file or key folder inside a repository could be committed and pushed by mistake: refused. Inside a repository that
 * was never used the answer is yes, with a line that says so (returned for the command to print).
 * @returns {string} a caution to print, or ''
 */
export function refuseInsideRepository (target, what) {
  const repository = repositoryOf(target)
  if (!repository) return ''
  if (repositoryInUse(repository)) throw new Refused(`${what} is inside a repository (${repository}). Keep the private key in a folder outside every repository.`)
  return `Mind: ${repository} is itself an empty git repository (no commit, nowhere to push to). That is harmless as it is; if it is ever used, keep the key out of it.`
}

let pipedLines = null
/**
 * Asks for a passphrase. In a terminal nothing typed is shown. When the input is not a terminal (a test, a pipe) the next
 * line of it is taken.
 */
export async function askHidden (question) {
  const stdin = process.stdin
  if (!stdin.isTTY) {
    pipedLines ??= (await readAll(stdin)).split(/\r?\n/)
    process.stderr.write(question + '\n')
    return pipedLines.shift() ?? ''
  }
  return new Promise((resolve, reject) => {
    process.stderr.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let typed = ''
    const done = () => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stderr.write('\n') }
    function onData (chunk) {
      // Strip terminal bracketed-paste markers and ANSI escape sequences (e.g. arrow keys or pasted text in Windows Terminal).
      const clean = chunk.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      for (const ch of clean) {
        if (ch === '\r' || ch === '\n') { done(); return resolve(typed) }
        if (ch === '\u0003') { done(); return reject(new Refused('Stopped.')) }
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
        else if (ch >= ' ') typed += ch
      }
    }
    stdin.on('data', onData)
  })
}

/** A new key pair: the private half as a passphrase-protected file's text, the public half as the app holds it. */
export function newKey (passphrase) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { pem: privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }), publicText: publicTextOf(publicKey) }
}

/** The public half the way electron/src/main/updateKeys.js holds it: base64 of the key's 32 bytes. */
export function publicTextOf (key) {
  return (key.type === 'public' ? key : createPublicKey(key)).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')
}

/** Opens a key file with its passphrase. */
export function openKey (file, passphrase) {
  let pem
  try {
    pem = readFileSync(file, 'utf8')
  } catch {
    throw new Refused(`There is no key file at ${file}.`)
  }
  if (!pem.includes('ENCRYPTED PRIVATE KEY')) throw new Refused(`${file} is not a key file made by "node scripts/update-key.mjs new".`)
  try {
    const privateKey = createPrivateKey({ key: pem, passphrase })
    return { privateKey, publicText: publicTextOf(privateKey) }
  } catch {
    throw new Refused('That passphrase does not open this key file.')
  }
}

/** The note for one file of a release: what the app reads beside the installer. */
export async function noteFor (file, version, privateKey) {
  const { size, sha512 } = await hashFile(file)
  const fields = { version, file: path.basename(file), size, sha512 }
  const lines = noteLines(fields)
  return { fields, text: `${lines}---\n${sign(null, Buffer.from(lines), privateKey).toString('base64')}\n` }
}

/** Runs a command's main function; a refusal is one plain line and exit code 2, anything else is shown as it is. */
export async function run (main) {
  try {
    await main()
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    console.error(`\nNOT DONE: ${error.message}`)
    process.exit(2)
  }
}
