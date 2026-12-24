import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Enumerate production calls so moving triage or adding a spawn cannot evade the policy. */
describe('plan queue machine session call-site guard', () => {
  it('tags every createInstance call with its queue role and run', () => {
    const directory = join(process.cwd(), 'src/main/plan-queue');
    const calls: Array<{ file: string; role: string; hasRun: boolean }> = [];
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))) {
      const source = ts.createSourceFile(file, readFileSync(join(directory, file), 'utf8'), ts.ScriptTarget.Latest, true);
      const property = (object: ts.ObjectLiteralExpression, name: string) => object.properties.find(
        (entry): entry is ts.PropertyAssignment => ts.isPropertyAssignment(entry) && entry.name.getText(source) === name,
      );
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'createInstance') {
          const options = node.arguments[0];
          if (file === 'plan-queue-spawn.ts') {
            // Both the reopen and fresh fallback retain the routed config's tags.
            const declarations = source.statements.filter(ts.isFunctionDeclaration)
              .flatMap(fn => fn.body?.statements ?? [])
              .filter(ts.isVariableStatement)
              .flatMap(statement => statement.declarationList.declarations);
            const declared = (name: string) => declarations.find(declaration => declaration.name.getText(source) === name)?.initializer;
            const resolveRoute = declared('resolveRoute');
            expect(resolveRoute && ts.isArrowFunction(resolveRoute) && ts.isBlock(resolveRoute.body)).toBe(true);
            if (!resolveRoute || !ts.isArrowFunction(resolveRoute) || !ts.isBlock(resolveRoute.body)) return;
            const chosen = resolveRoute.body.statements.filter(ts.isVariableStatement)
              .flatMap(statement => statement.declarationList.declarations)
              .find(declaration => declaration.name.getText(source) === 'chosenRoute')?.initializer;
            expect(chosen && ts.isCallExpression(chosen) && chosen.expression.getText(source)).toBe('routeQueueSpawn');
            expect(chosen && ts.isCallExpression(chosen) && chosen.arguments[0].getText(source)).toBe('config');
            expect(declared('route')?.getText(source)).toBe('resolveRoute()');
            const route = resolveRoute.body.statements.find(ts.isReturnStatement)?.expression;
            expect(route && ts.isObjectLiteralExpression(route)).toBe(true);
            if (route && ts.isObjectLiteralExpression(route)) {
              expect(route.properties.map(entry => entry.getText(source)))
                .toEqual(['...chosenRoute', 'metadata: { ...chosenRoute.metadata, unattended: true, ...kindMark }']);
            }
            if (options && ts.isConditionalExpression(options)) {
              expect(options.whenFalse.getText(source)).toBe('route');
              expect(ts.isObjectLiteralExpression(options.whenTrue)).toBe(true);
              if (ts.isObjectLiteralExpression(options.whenTrue)) {
                expect(options.whenTrue.properties[0].getText(source)).toBe('...route');
                expect(property(options.whenTrue, 'metadata')).toBeUndefined();
              }
            } else {
              expect(options?.getText(source)).toBe('retryRoute');
              const block = ts.findAncestor(node, ts.isBlock);
              const statements = block?.statements.filter(statement => statement.end <= node.getStart(source));
              expect(statements?.slice(-2).map(statement => statement.getText(source))).toEqual([
                'const retryRoute = resolveRoute();',
                'checkDestination(retryRoute);',
              ]);
            }
            calls.push({ file, role: 'forwarded', hasRun: true });
            ts.forEachChild(node, visit);
            return;
          }
          const metadata = options && ts.isObjectLiteralExpression(options) ? property(options, 'metadata')?.initializer : undefined;
          const role = metadata && ts.isObjectLiteralExpression(metadata) ? property(metadata, 'planQueueRole')?.initializer : undefined;
          calls.push({ file, role: role && ts.isStringLiteral(role) ? role.text : 'MISSING',
            hasRun: Boolean(metadata && ts.isObjectLiteralExpression(metadata) && property(metadata, 'planQueueRunId')) });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(calls.sort((a, b) => a.role.localeCompare(b.role))).toEqual([
      { file: 'plan-queue-spawn.ts', role: 'forwarded', hasRun: true },
      { file: 'plan-queue-spawn.ts', role: 'forwarded', hasRun: true },
      // The live-test-copy stand-in caller tags itself with a role chosen at call time (worker, verifier or triage), so the
      // guard cannot read a literal; the module validates the role and the run it came from.
      { file: 'plan-queue-livetest-child-call.ts', role: 'MISSING', hasRun: true },
      // A live-test copy's stand-in for a child a restart left behind: machine work with no queue role or run mark, for the
      // same reason as the live-test child below, and tagged `spendPurpose: 'plan-queue'` the same way.
      { file: 'plan-queue-livetest-child-orphan.ts', role: 'MISSING', hasRun: false },
      // A live-test child is machine work but has no queue role or run mark: a run mark would let the parent tracker nest
      // it under the run (adoptOrphans), and the child-completion handler would then end it after every turn. It is
      // tagged `spendPurpose: 'plan-queue'`, which machineSessionReasonOf reads.
      { file: 'plan-queue-livetest-child.ts', role: 'MISSING', hasRun: false },
      // A live-test copy's stand-in checker takes the real checker's metadata (role and run) from the config it replaces, so
      // the guard cannot read literals; it adds `spendPurpose: 'plan-queue'` itself.
      { file: 'plan-queue-livetest-scripted-checker.ts', role: 'MISSING', hasRun: false },
      // James starts this one and talks to it, so it is an ordinary session, not a machine one.
      { file: 'plan-queue-set-aside.ts', role: 'MISSING', hasRun: false },
      { file: 'plan-queue-triage.ts', role: 'triage', hasRun: true },
      { file: 'plan-queue-checker-spawn.ts', role: 'verifier', hasRun: true },
      { file: 'plan-queue-worker-launch.ts', role: 'worker', hasRun: true },
    ]);
  });
});
