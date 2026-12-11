import { spawnSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))

const mode = process.argv[2]
if (mode && !['--static-only', '--publication'].includes(mode)) {
  throw new Error('Usage: node scripts/check-contracts.mjs [--static-only | --publication]')
}

const errors = []
const host = 'src/lib/host.ts'
const edge = 'supabase/functions/host-op/index.ts'
const files = globSync('src/**/*.{ts,js,svelte}').sort()

function parse(file, text = readFileSync(file, 'utf8')) {
  if (file.endsWith('.svelte')) {
    let scripts = ''
    for (const match of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)) {
      const start = match.index + match[1].length
      scripts += text.slice(scripts.length, start).replace(/[^\r\n]/g, ' ') + match[2]
    }
    text = scripts
  }
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

function text(node) {
  return node && (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) ? node.text : undefined
}

function literal(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined
}

function property(node, key) {
  const field =
    node &&
    ts.isObjectLiteralExpression(node) &&
    node.properties.find((prop) => text(prop.name) === key)
  if (!field) return undefined
  if (ts.isPropertyAssignment(field)) return field.initializer
  if (ts.isShorthandPropertyAssignment(field)) return field.name
}

function location(node) {
  const source = node.getSourceFile()
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
  return `${source.fileName}:${line + 1}`
}

function branches(node) {
  if (node && ts.isConditionalExpression(node)) {
    return [...branches(node.whenTrue), ...branches(node.whenFalse)]
  }
  return [node]
}

const printer = ts.createPrinter({ removeComments: true })

function normalized(file) {
  const source = parse(file)
  const imports = source.statements
    .filter((node) => ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    .map((node) => node.moduleSpecifier)
    .filter((specifier) => literal(specifier)?.startsWith('.'))
  let body = source.text
  for (const specifier of imports.reverse()) {
    const path = specifier.text.replace(/^\.\.\/\.\.\/\.\.\/src\/lib\//, './').replace(/\.ts$/, '')
    body =
      body.slice(0, specifier.getStart(source)) + JSON.stringify(path) + body.slice(specifier.end)
  }
  return printer.printFile(parse(file, body))
}

function checkHost() {
  const actions = new Set()
  let headers
  walk(parse(edge), (node) => {
    if (ts.isSwitchStatement(node) && node.expression.getText() === 'body.action') {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) actions.add(literal(clause.expression))
      }
    }
    if (ts.isVariableDeclaration(node) && text(node.name) === 'corsHeaders') {
      headers = literal(property(node.initializer, 'Access-Control-Allow-Headers'))
    }
  })
  if (!actions.size || !headers) errors.push(`${edge}: missing action switch or CORS allow-list`)
  const allowed = new Set(
    headers
      ?.toLowerCase()
      .split(',')
      .map((header) => header.trim())
  )
  const libs = files.filter((file) => file.startsWith('src/lib/') && !file.endsWith('.svelte'))
  const program = ts.createProgram(libs, {
    target: ts.ScriptTarget.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    strict: true,
  })
  const checker = program.getTypeChecker()

  function checkAction(action, call) {
    for (const branch of branches(action)) {
      const type = branch && checker.getTypeAtLocation(branch)
      const values = type?.isUnion() ? type.types : [type]
      if (values.some((value) => !value?.isStringLiteral())) {
        errors.push(`${location(call)}: host-op action is not a known string or literal union`)
        continue
      }
      for (const value of values) {
        if (!actions.has(value.value)) {
          errors.push(`${location(call)}: host-op has no case for ${value.value}`)
        }
      }
    }
  }

  function checkHeaders(node, call, forwarding = false) {
    if (!node) return
    if (!ts.isObjectLiteralExpression(node)) {
      errors.push(`${location(call)}: cannot resolve host-op headers`)
      return
    }
    for (const field of node.properties) {
      if (forwarding && ts.isSpreadAssignment(field) && text(field.expression) === 'headers') {
        continue
      }
      const header = text(field.name)
      if (!header || !allowed.has(header.toLowerCase())) {
        errors.push(
          `${location(field)}: ${header ?? 'dynamic header'} is not allowed by host-op CORS`
        )
      }
    }
  }

  for (const file of libs) {
    const source = program.getSourceFile(file)
    const helpers = new Map(
      file === host
        ? [
            ['invoke', 'invoke'],
            ['callFn', 'callFn'],
          ]
        : []
    )
    for (const stmt of source.statements) {
      if (
        !ts.isImportDeclaration(stmt) ||
        !/\/host(?:\.ts)?$/.test(literal(stmt.moduleSpecifier))
      ) {
        continue
      }
      for (const { name, propertyName } of stmt.importClause?.namedBindings?.elements ?? []) {
        helpers.set(name.text, (propertyName ?? name).text)
      }
    }
    walk(source, (call) => {
      if (!ts.isCallExpression(call)) return
      const { expression, arguments: args } = call
      const helper = helpers.get(text(expression))
      if (helper === 'callFn') {
        for (const body of branches(args[1])) {
          const action = property(body, 'action')
          const forwarding =
            file === host && action && ts.isShorthandPropertyAssignment(action.parent)
          if (!forwarding) checkAction(action, call)
        }
        checkHeaders(args[2], call)
      } else if (helper === 'invoke') {
        checkAction(args[1], call)
      } else if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === 'invoke' &&
        literal(args[0]) === 'host-op'
      ) {
        const body = property(args[1], 'body')
        if (!(file === host && text(body) === 'body')) checkAction(property(body, 'action'), call)
        checkHeaders(property(args[1], 'headers'), call, file === host)
      }
    })
  }
}

function checkRealtime(published) {
  const subscriptions = new Set()
  for (const file of files) {
    const source = parse(file)
    const arrays = new Map()
    walk(source, (node) => {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        arrays.set(text(node.name), node.initializer)
      }
    })
    walk(source, (node) => {
      if (
        !ts.isCallExpression(node) ||
        !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.name.text !== 'on' ||
        literal(node.arguments[0]) !== 'postgres_changes'
      ) {
        return
      }
      const filter = node.arguments[1]
      const schema = literal(property(filter, 'schema'))
      const table = property(filter, 'table')
      let tables = [literal(table)]
      if (table && ts.isIdentifier(table)) {
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (!ts.isForOfStatement(parent) || !ts.isVariableDeclarationList(parent.initializer)) {
            continue
          }
          if (!parent.initializer.declarations.some((decl) => text(decl.name) === table.text))
            continue
          const collection = parent.expression
          const list = ts.isIdentifier(collection) ? arrays.get(collection.text) : collection
          if (list && ts.isArrayLiteralExpression(list)) tables = list.elements.map(literal)
          break
        }
      }
      if (!schema || !tables.length || tables.some((name) => !name)) {
        errors.push(`${location(node)}: cannot resolve Realtime schema/table`)
        return
      }
      for (const name of tables) {
        const key = `${schema}.${name}`
        subscriptions.add(key)
        if (published && !published.has(key)) {
          errors.push(`${location(node)}: ${key} is not in supabase_realtime`)
        }
      }
    })
  }
  if (!subscriptions.size) errors.push('No Realtime subscriptions found')
  if (published && !errors.length) {
    console.log(`check-contracts: ${subscriptions.size} Realtime tables published`)
  }
}

if (mode === '--publication') {
  checkRealtime(new Set(readFileSync(0, 'utf8').trim().split(/\r?\n/)))
} else {
  // results + supabase are intentional splits, not vendored copies (P-1526,
  // _shared type-only header) — parity can never hold for them. The other
  // four must match exactly modulo import paths and comments.
  for (const name of ['bonuses', 'game', 'paged', 'scoring']) {
    const client = `src/lib/${name}.ts`
    const vendored = `supabase/functions/_shared/${name}.ts`
    if (normalized(client) !== normalized(vendored)) {
      errors.push(`Vendored parity drift: ${vendored} differs from ${client}`)
    }
  }
  const driftCount = errors.length
  checkHost()
  if (errors.length === driftCount) console.log('check-contracts: host-op actions and CORS match')
  if (mode === '--static-only') {
    checkRealtime()
    console.log('check-contracts: live publication check deferred to the SQL lane')
  } else {
    const sql = spawnSync('bash', [resolve('tests/run-sql.sh'), '--realtime-only'], {
      stdio: 'inherit',
    })
    if (sql.status !== 0) errors.push(sql.error?.message ?? 'Realtime publication check failed')
  }
}

for (const error of errors) console.error(error)
if (errors.length) process.exitCode = 1
