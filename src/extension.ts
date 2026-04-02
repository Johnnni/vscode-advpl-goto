import * as vscode from 'vscode';
import * as fs from 'fs';

// Indice: "metodo|classe" -> Location (construido uma vez na ativacao)
const methodIndex = new Map<string, vscode.Location>();
let indexReady = false;

export function activate(context: vscode.ExtensionContext) {

    // Constroi indice ao ativar
    buildIndex();

    // Atualiza indice ao salvar um arquivo
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument(doc => {
            if (/\.(tlpp|prw|prx|prg)$/i.test(doc.fileName)) {
                indexFile(doc.uri, doc.getText());
            }
        })
    );

    context.subscriptions.push(
        vscode.languages.registerDefinitionProvider(
            [{ language: 'advpl' }],
            new AdvplDefinitionProvider()
        )
    );
}

export function deactivate() {}

// Varre todos os arquivos ADVPL do workspace e indexa as definicoes de Method
async function buildIndex() {
    indexReady = false;
    methodIndex.clear();

    const files = await vscode.workspace.findFiles(
        '**/*.{tlpp,prw,prx,prg}',
        '**/node_modules/**'
    );

    for (const uri of files) {
        try {
            const content = fs.readFileSync(uri.fsPath, 'latin1');
            indexFile(uri, content);
        } catch {
            // ignora arquivos ilegíveis
        }
    }

    indexReady = true;
}

// Extrai "Method X Class Y" de um conteudo e insere no indice
function indexFile(uri: vscode.Uri, content: string) {
    // Remove entradas antigas deste arquivo
    for (const [key, loc] of methodIndex) {
        if (loc.uri.fsPath === uri.fsPath) {
            methodIndex.delete(key);
        }
    }

    const pattern = /^\s*Method\s+(\w+)\b.*\bClass\s+(\w+)\b/i;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(pattern);
        if (m) {
            const key = `${m[1]}|${m[2]}`.toLowerCase();
            methodIndex.set(key, new vscode.Location(uri, new vscode.Position(i, 0)));
        }
    }
}

class AdvplDefinitionProvider implements vscode.DefinitionProvider {

    async provideDefinition(
        document: vscode.TextDocument,
        position: vscode.Position
    ): Promise<vscode.Location | null> {

        // 1. Palavra sob o cursor
        const wordRange = document.getWordRangeAtPosition(position, /\w+/);
        if (!wordRange) return null;
        const methodName = document.getText(wordRange);

        // 2. Deve ser precedida por ':' (chamada de metodo)
        if (wordRange.start.character === 0) return null;
        const charBefore = document.getText(new vscode.Range(
            wordRange.start.translate(0, -1),
            wordRange.start
        ));
        if (charBefore !== ':') return null;

        // 3. Token antes do ':' (o receiver)
        const lineText = document.lineAt(position.line).text;
        const colonPos = wordRange.start.character - 1;
        const textBeforeColon = lineText.substring(0, colonPos);

        // 4. Resolve o nome da classe
        let className: string | null = null;

        // Caso A: ClassName():Method  (chamada inline sem variavel)
        const inlineMatch = textBeforeColon.match(/(\w+)\s*\(\s*\)\s*$/);
        if (inlineMatch) {
            className = inlineMatch[1];
        } else {
            // Caso B: oVar:Method  (variavel com tipo resolvido acima)
            const receiverMatch = textBeforeColon.match(/(\w+)\s*$/);
            if (!receiverMatch) return null;
            const receiver = receiverMatch[1];

            if (receiver.toLowerCase() === 'self') {
                className = this.getCurrentClass(document, position.line);
            } else {
                className = this.resolveClassFromVar(document, position.line, receiver);
            }
        }

        if (!className) return null;

        // 5. Lookup no indice
        const key = `${methodName}|${className}`.toLowerCase();
        return methodIndex.get(key) ?? null;
    }

    private getCurrentClass(document: vscode.TextDocument, fromLine: number): string | null {
        for (let i = fromLine; i >= 0; i--) {
            const match = document.lineAt(i).text.match(/^\s*Class\s+(\w+)/i);
            if (match) return match[1];
        }
        return null;
    }

    private resolveClassFromVar(document: vscode.TextDocument, fromLine: number, varName: string): string | null {
        const assignPattern = new RegExp(`\\b${varName}\\s*:=\\s*(\\w+)\\s*\\(\\s*\\)\\s*:\\s*New\\s*\\(`, 'i');
        const declPattern   = new RegExp(`\\bLocal\\s+${varName}\\s+as\\s+(\\w+)`, 'i');

        for (let i = fromLine; i >= 0; i--) {
            const line = document.lineAt(i).text;
            const m = line.match(assignPattern) ?? line.match(declPattern);
            if (m) return m[1];
        }
        return null;
    }
}
