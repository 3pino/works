// Commands for `rollout` (scripts/rollout.mjs): running them, and GitHub through this device's `gh` login.
import { spawn } from 'node:child_process';
import { isTransient, releaseVersion } from './check-pins.mjs';

/** The environment for git, npm and cargo: not the repository or the npm run that started rollout. */
export function cleanEnv(env = process.env) {
  const out = { ...env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };
  for (const key of Object.keys(out)) {
    if (/^(npm_|GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY)$)/.test(key)) delete out[key];
  }
  return out;
}

/** Runs a command and resolves with its stdout. The error holds the end of its output. */
export function exec(command, args, { cwd, input, env = cleanEnv() } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve(stdout);
      const output = `${stdout}\n${stderr}`.trim().split('\n').slice(-15).join('\n');
      reject(Object.assign(new Error(`${command} ${args.join(' ')} failed (${code})\n${output}`), { stdout, stderr, code }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

/** `exec` that tries again after a server or network error. */
export async function execRetry(command, args, options) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await exec(command, args, options);
    } catch (e) {
      if (attempt >= 4 || !isTransient(`${e.message}\n${e.stderr ?? ''}`)) throw e;
      await new Promise((done) => setTimeout(done, attempt * 10_000));
    }
  }
}

/** What rollout asks of GitHub. Repositories are `owner/name`. */
export function githubHost() {
  const gh = (args, options) => execRetry('gh', args, options);
  const json = async (args) => JSON.parse(await gh(args));
  return {
    url: (repo) => `https://github.com/${repo}.git`,
    /** The version of the published latest release. */
    published: async (repo) =>
      releaseVersion(await execRetry('curl', ['-sS', '--fail', '--head', '--max-time', '30', `https://github.com/${repo}/releases/latest`])),
    openPRs: (repo) =>
      json(['pr', 'list', '-R', repo, '--state', 'open', '--limit', '200', '--json', 'number,url,headRefName,headRefOid,body,isCrossRepository,baseRefName']),
    createPR: async (repo, { head, base, title, body }) => {
      const out = await gh(['pr', 'create', '-R', repo, '--head', head, '--base', base, '--title', title, '--body-file', '-'], { input: body });
      const url = out.match(/https:\/\/github\.com\/\S+\/pull\/(\d+)/);
      if (!url) throw new Error(`gh pr create printed no URL: ${out}`);
      return { number: Number(url[1]), url: url[0], headRefName: head };
    },
    editPR: (repo, number, { title, body }) => gh(['pr', 'edit', String(number), '-R', repo, '--title', title, '--body-file', '-'], { input: body }),
    closePR: (repo, number, comment) => gh(['pr', 'close', String(number), '-R', repo, '--delete-branch', '--comment', comment]),
    /** { state: OPEN | CLOSED | MERGED, mergeable: MERGEABLE | CONFLICTING | UNKNOWN } */
    viewPR: (repo, number) => json(['pr', 'view', String(number), '-R', repo, '--json', 'state,mergeable']),
    /** Merges only if the head is still `sha`, so nothing that CI did not see gets in. */
    mergePR: (repo, number, sha) => gh(['pr', 'merge', String(number), '-R', repo, '--merge', '--match-head-commit', sha, '--delete-branch']),
    /** The workflow runs of a commit. */
    runs: async (repo, sha) => (await json(['api', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`])).workflow_runs,
    /** The latest workflow runs of the repository, newest first. */
    recentRuns: async (repo) => (await json(['api', `repos/${repo}/actions/runs?per_page=100`])).workflow_runs,
    /** The URL of the first failed job of a run. */
    failedJob: async (repo, runId) => {
      const { jobs } = await json(['api', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`]);
      return jobs.find((j) => j.conclusion && !['success', 'skipped', 'neutral'].includes(j.conclusion))?.html_url ?? null;
    },
  };
}
