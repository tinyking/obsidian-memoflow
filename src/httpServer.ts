import http from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { LocationType, Memo, MemoflowSettings } from './types';
import type { MemoStore } from './store';

export interface HttpDeps {
  store: MemoStore;
  getSettings: () => MemoflowSettings;
  onChange: () => void;
  log: (msg: string) => void;
}

export class MemoFlowHttpServer {
  private server: Server | null = null;

  constructor(private deps: HttpDeps) {}

  get isRunning(): boolean {
    return this.server !== null;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const s = this.deps.getSettings();
    if (!s.enableHttpApi) return;

    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    this.server = server;

    return new Promise<void>((resolve, reject) => {
      server.once('error', (err) => {
        this.deps.log('HTTP server error: ' + (err as Error).message);
        this.server = null;
        reject(err);
      });
      server.listen(s.httpApiPort, s.httpApiIpType, () => {
        this.deps.log(`HTTP API listening on http://${s.httpApiIpType}:${s.httpApiPort}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    if (!srv) return;
    return new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  async restart(): Promise<void> {
    await this.stop();
    if (this.deps.getSettings().enableHttpApi) {
      try {
        await this.start();
      } catch (e) {
        console.error('[MemoFlow] Failed to restart HTTP server', e);
      }
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const setCors = () => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    };
    const sendJson = (code: number, body: unknown) => {
      setCors();
      res.statusCode = code;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
    };

    if (req.method === 'OPTIONS') {
      setCors();
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const s = this.deps.getSettings();

      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/api/health')) {
        sendJson(200, { ok: true, name: 'MemoFlow', version: '1.0.0' });
        return;
      }

    // Optional bearer token protection when configured
    if (s.httpApiToken) {
      const auth = req.headers.authorization || '';
      const queryToken = url.searchParams.get('token') || '';
      if (auth !== `Bearer ${s.httpApiToken}` && queryToken !== s.httpApiToken) {
        sendJson(401, { ok: false, error: 'Unauthorized: provide Authorization: Bearer <token>' });
        return;
      }
    }

    try {
      if (req.method === 'GET' && (url.pathname === '/api/memos' || url.pathname === '/')) {
        const all = await this.deps.store.scanAllMemos();
        const tag = url.searchParams.get('tag');
        const q = url.searchParams.get('q');
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 50)));
        let list = all.filter((m) => !m.archived && !m.inTrash);
        if (tag) list = list.filter((m) => m.tags.some((t) => t === tag.replace(/^#/, '')));
        if (q) list = list.filter((m) => m.content.toLowerCase().includes(q.toLowerCase()));
        list.sort((a, b) => b.timestamp - a.timestamp);
        sendJson(200, {
          ok: true,
          count: list.length,
          data: list.slice(0, limit).map((m) => ({
            id: m.id,
            content: m.content,
            tags: m.tags,
            time: m.time,
            date: m.dateStr,
            path: m.path,
          })),
        });
        return;
      }

      if (req.method === 'POST' && (url.pathname === '/api/memos' || url.pathname === '/api/capture' || url.pathname === '/')) {
        const body = await readBody(req);
        const parsed = body ? JSON.parse(body) : {};
        const content = String(parsed.content || parsed.text || '').trim();
        if (!content) {
          sendJson(400, { ok: false, error: 'Missing "content" field' });
          return;
        }
        const loc = String(parsed.location || s.defaultLocation).toUpperCase() as LocationType;
        const validLocs: LocationType[] = ['DAILY', 'JOURNAL', 'FILE', 'MULTI', 'CANVAS'];
        const finalLoc = validLocs.includes(loc) ? loc : 'DAILY';
        const created = await this.deps.store.createMemo(content, finalLoc, { target: parsed.target });
        this.deps.onChange();
        sendJson(201, { ok: true, data: { id: created.id, path: created.path, content: created.content } });
        return;
      }

      sendJson(404, { ok: false, error: 'Not found' });
    } catch (e) {
      sendJson(500, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
