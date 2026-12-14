// GPU integration test in a temporary Chrome profile, with no account,
// backend, remote imagery or private car/track models required.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const binary = process.env.CHROME_BIN ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-graphics-'))
const { promise, resolve, reject } = Promise.withResolvers()
const timeout = setTimeout(() => reject(new Error('Replay render timed out')), 180_000)
let server, chrome, stderr = ''
try {
  server = await createServer({
    root: path.join(root, 'tests/fixtures'), configFile: false, publicDir: false,
    cacheDir: path.join(profile, 'vite'),
    server: { host: '127.0.0.1', hmr: false, fs: { allow: [path.join(root, 'src'), path.join(root, 'node_modules'), path.join(root, 'tests/fixtures')] } },
    plugins: [{
      name: 'replay-test',
      configureServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url === '/') {
            res.setHeader('Content-Type', 'text/html')
            res.end(`<!doctype html><div id="stage" style="width:640px;height:360px"></div>
              <script>
                const report = error => fetch('/result', { method: 'POST', body: String(error?.stack || error || '') })
                window.onerror = (message, file, line, col, error) => report(error || message)
                window.onunhandledrejection = event => report(event.reason)
                console.error = (...args) => report(args.join(' '))
              </script>
              <script type="module">
                import { smoke } from './replayGraphics.ts'
                import { checkModelCache } from './replayModelCache.ts'
                await checkModelCache()
                await smoke()
                await report()
              </script>`)
          } else if (req.method === 'POST' && req.url === '/result') {
            let error = ''
            req.setEncoding('utf8')
            req.on('data', part => { error += part })
            req.on('end', () => { res.end('OK'); error ? reject(new Error(error)) : resolve() })
          } else next()
        })
      },
    }],
  })
  await server.listen()
  chrome = spawn(binary, [
    '--headless=new', '--enable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--force-device-scale-factor=1',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--user-data-dir=' + profile, server.resolvedUrls.local[0],
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  chrome.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000) })
  chrome.on('error', reject)
  chrome.once('exit', code => reject(new Error('Chrome exited ' + code + ' ' + stderr)))
  await promise
  console.log('Replay WebGL smoke test passed')
} catch (error) {
  if (stderr) console.error(stderr)
  throw error
} finally {
  clearTimeout(timeout)
  if (chrome?.pid && chrome.exitCode == null) {
    const closed = new Promise(done => chrome.once('exit', done))
    chrome.kill()
    await closed
  }
  await server?.close()
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
}
