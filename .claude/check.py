# The reading helper's check before every tool call: its settings run this file, and the helper can change neither.
# It has web search, web fetch, its own files in /tmp/brief, and on the command line its own script (tools/web.mjs) and
# nothing else. So the locks in that script (what it may never type, type in or click) hold: it cannot write or run another.
# Reads what Claude Code sends on stdin; exit 0 lets the call through, exit 2 refuses it with the words on stderr.
import json
import os
import shlex
import sys

TOOLS = {'WebSearch', 'WebFetch', 'Bash', 'Read', 'Write', 'Glob', 'Grep', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'}
BRIEF = '/tmp/brief/'
OPERATORS = set('();<>|&')


def refuse(why):
    sys.stderr.write('Refused: ' + why)
    sys.exit(2)


def bash_refusal(cmd):
    """Why this command line may not run, or None. Only `node tools/web.mjs ...`, one command, nothing the shell would expand."""
    if any(c in cmd for c in '\n\r`$'):
        return 'one command on one line, with no $ or backquote in it.'
    try:
        lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        words = list(lex)
    except ValueError:
        return 'the quotes in that command do not close.'
    if any(w and set(w) <= OPERATORS for w in words):
        return 'one command only, with no ; & | < > or brackets outside quotes. Put each address and caption in single quotes.'
    if words[:2] != ['node', 'tools/web.mjs'] or len(words) < 3:
        return 'the command line is for node tools/web.mjs and nothing else. Look at your files with Read and Glob.'
    return None


def main():
    d = json.load(sys.stdin)
    name = d.get('tool_name', '')
    args = d.get('tool_input') or {}
    if name not in TOOLS:
        refuse('the reading helper has web search, web fetch, its own script on the command line and its files in /tmp/brief, and nothing else.')
    if name == 'Bash':
        why = bash_refusal(str(args.get('command', '')))
        if why:
            refuse(why)
    if name == 'Write':
        path = os.path.normpath(str(args.get('file_path', ''))).replace('\\', '/')
        if not path.startswith(BRIEF):
            refuse('files go in /tmp/brief and nowhere else, such as /tmp/brief/notes.md.')
    sys.exit(0)


if __name__ == '__main__':
    main()
