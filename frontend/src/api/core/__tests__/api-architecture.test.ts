import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(process.cwd(), 'src')

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') return []
      return sourceFiles(fullPath)
    }
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.test.tsx')
      ? [fullPath]
      : []
  })
}

function directServiceTransport(source: ts.SourceFile): string[] {
  const violations: string[] = []
  const isTransport = (target: string) => target === 'axios' || target.startsWith('axios/')
    || /(?:^|\/)core\/clients(?:\.[cm]?[jt]s)?$/.test(target)
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly
      const target = node.moduleSpecifier
      if (!typeOnly && target && ts.isStringLiteral(target) && isTransport(target.text)) {
        violations.push(`direct transport import ${target.text}`)
      }
    }
    if (ts.isCallExpression(node)) {
      const { expression, arguments: args } = node
      const name = ts.isIdentifier(expression) ? expression.text
        : ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined
      const target = args[0]
      if ((expression.kind === ts.SyntaxKind.ImportKeyword || name === 'require')
        && target && ts.isStringLiteral(target) && isTransport(target.text)) {
        violations.push(`direct transport import ${target.text}`)
      }
      const fetchReceiver = ts.isPropertyAccessExpression(expression) ? expression.expression.getText(source) : undefined
      if (name === 'fetch' && (!fetchReceiver || ['window', 'globalThis', 'self'].includes(fetchReceiver))) {
        violations.push('direct fetch call')
      }
    }
    if (ts.isNewExpression(node) && /(?:^|\.)XMLHttpRequest$/.test(node.expression.getText(source))) {
      violations.push('direct XMLHttpRequest call')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

describe('frontend API architecture', () => {
  it('keeps feature service HTTP transport inside resource APIs', () => {
    const apiRoot = path.join(sourceRoot, 'api')
    const violations = sourceFiles(apiRoot).filter((file) => file.endsWith('.service.ts')).flatMap((file) => {
      const parsed = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      return directServiceTransport(parsed).map((violation) => `${path.relative(sourceRoot, file)}: ${violation}`)
    })
    expect(violations, violations.join('\n')).toEqual([])
  })

  it('catches service transport imports and direct calls while allowing resource and type imports', () => {
    const code = [
      "import { resourceApi } from './resource.api'",
      "import type { AxiosRequestConfig } from 'axios'",
      'resourceApi.fetch()',
      "import { apiClient as renamed } from '../core/clients'",
      "import('axios')",
      "window.fetch('/api/example')",
      'new XMLHttpRequest()',
    ].join('\n')
    const parsed = ts.createSourceFile('example.service.ts', code, ts.ScriptTarget.Latest, true)
    expect(directServiceTransport(parsed)).toEqual([
      'direct transport import ../core/clients', 'direct transport import axios', 'direct fetch call', 'direct XMLHttpRequest call',
    ])
  })

  it('keeps active Hub and auth-backend HTTP calls inside src/api clients', () => {
    const violations: string[] = []

    for (const file of sourceFiles(sourceRoot)) {
      if (file.startsWith(path.join(sourceRoot, 'api') + path.sep)) continue
      const relativeFile = path.relative(sourceRoot, file).replaceAll('\\', '/')

      const source = fs.readFileSync(file, 'utf8')
      const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
          const target = (node.moduleSpecifier as ts.StringLiteral).text
          if (target.endsWith('.api') || target.includes('api/core/clients')) {
            violations.push(`${relativeFile}: direct resource/client import ${target}`)
          }
        }
        if (ts.isCallExpression(node)) {
          const expression = node.expression
          const isFetch = ts.isIdentifier(expression) && expression.text === 'fetch'
          const isAxiosMethod = ts.isPropertyAccessExpression(expression)
            && ts.isIdentifier(expression.expression)
            && expression.expression.text === 'axios'
            && ['get', 'post', 'put', 'patch', 'delete', 'request'].includes(expression.name.text)

          if ((isFetch || isAxiosMethod) && node.arguments[0]) {
            const target = node.arguments[0].getText(parsed)
            const isHealthProbe = relativeFile === 'lib/network.ts' && target.includes('/api/health')
            if (!isHealthProbe && (target.includes('/api/') || target.includes('/login-auth/') || target.includes('/cdn/'))) {
              const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1
              violations.push(`${relativeFile}:${line} -> ${target}`)
            }
          }
        }
        ts.forEachChild(node, visit)
      }

      visit(parsed)
    }

    expect(violations, violations.join('\n')).toEqual([])
  })
})
