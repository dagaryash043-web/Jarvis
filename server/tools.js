import { searchWeb, fetchWebPage, formatSearchResults } from './search.js';
import { desktopTools } from './desktop.js';
import { runComputerAction, ComputerError } from './computer.js';
import { projectTools } from './project-files.js';
import { fileTools, fileAction } from './workspace.js';
import { browserTool } from './browser.js';
import { imageTool } from './images.js';
import { appTools } from './connected-apps.js';
import { scheduleTools } from './schedules.js';
import { codeTool, runCode } from './code-runner.js';
import { analysisTool } from './analysis.js';
import { mathAnswer } from './answers.js';
import {clockTool,clockResult} from './world-clock.js';
import { memoryTools, memoryToolResult } from './memory.js';
import { skillTools, skillToolResult } from './skills.js';
import { subagentTools, subagentToolResult } from './subagents.js';
import { sandboxTool, sanitizeSandboxArgs } from './sandbox.js';
import { chatSearchTool } from './chat-index.js';

const SEARCH_DESC =
  'Search the public web for current information. Returns titles, links and snippets. Always cite the URLs you use.';
const FETCH_DESC = 'Open a public http(s) web page and return its readable text for summarising or answering questions.';

export function buildToolDefinitions(enabled = {}) {
  const defs = [];
  if (enabled['web-search']) {
    defs.push({
      type: 'function',
      function: {
        name: 'web_search',
        description: SEARCH_DESC,
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'The search query' },
            limit: { type: 'integer', description: 'How many results to return (1-8)', minimum: 1, maximum: 8 }
          },
          required: ['query']
        }
      }
    });
    defs.push({
      type: 'function',
      function: {
        name: 'fetch_page',
        description: FETCH_DESC,
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'The http(s) URL of the page to read' },
            max_chars: { type: 'integer', description: 'Maximum characters of text to return (500-20000)' }
          },
          required: ['url']
        }
      }
    });
  }
  if (enabled['computer-use']) {
    defs.push(...desktopTools);
    const pid = { type: 'integer', description: 'PID from a computer_windows result in this reply. Jarvis refocuses and verifies this window after approval.' };
    defs.push(
      {
        type: 'function',
        function: {
          name: 'computer_screenshot',
          description:
            'Take a screenshot of the whole Windows desktop (all monitors) and return it as a Markdown image plus a saved file reference. Only use when the user asks you to look at their screen.',
          parameters: { type: 'object', properties: {} }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_windows',
          description: 'List open application windows on this Windows PC. Use the returned window number with computer_inspect before operating named controls. Only use PID for manual keyboard or coordinate input.',
          parameters: { type: 'object', properties: {} }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_focus',
          description: 'Bring an open window to the foreground so it can receive clicks or typed text. Pass part of its title or process name.',
          parameters: {
            type: 'object',
            properties: { title: { type: 'string', description: 'Part of the window title or process name' } },
            required: ['title']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_click',
          description: 'Click a point inside a listed window. Give absolute screen coordinates in pixels.',
          parameters: {
            type: 'object',
            properties: {
              pid,
              x: { type: 'integer', description: 'Screen X coordinate in pixels' },
              y: { type: 'integer', description: 'Screen Y coordinate in pixels' },
              button: { type: 'string', enum: ['left', 'right', 'middle'] },
              double: { type: 'boolean', description: 'Double-click when true' }
            },
            required: ['pid', 'x', 'y']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_move',
          description: 'Move the mouse cursor to screen coordinates (pixels).',
          parameters: {
            type: 'object',
            properties: { x: { type: 'integer' }, y: { type: 'integer' } },
            required: ['x', 'y']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_type',
          description: 'Type text into a listed window using the keyboard.',
          parameters: {
            type: 'object',
            properties: { pid, text: { type: 'string', description: 'Text to type (max 5000 characters)' } },
            required: ['pid', 'text']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'computer_key',
          description: 'Press a key or keyboard shortcut, for example "enter", "ctrl+s", "alt+tab".',
          parameters: {
            type: 'object',
            properties: { pid, keys: { type: 'string', description: 'Key or shortcut such as ctrl+s' } },
            required: ['pid', 'keys']
          }
        }
      }
    );
  }
  if (enabled.workspace) defs.push(...fileTools);
  if (enabled['project-files']) defs.push(...projectTools.filter(t=>enabled.browser || !['project_preview','project_app'].includes(t.function.name)));
  if (enabled.browser) defs.push(browserTool);
  if (enabled.code) defs.push(codeTool);
  if (enabled.calculator) defs.push({type:'function',function:{
    name:'calculate',
    description:'Verify one calculation locally. Supports + - * / ^ and parentheses, percentage changes and common unit conversions. Examples include (125 + 75) * 1.18, 15% off 200, percentage change from 80 to 100, and 24 GiB to GB. Use explicit quantities, no scripts.',
    parameters:{type:'object',properties:{expression:{type:'string',description:'One expression up to 280 characters.'}},required:['expression']}
  }});
  if (enabled.calculator) defs.push(clockTool);
  if (enabled.analysis) defs.push(analysisTool);
  if (enabled.schedules) defs.push(...scheduleTools);
  if (enabled.images) defs.push(imageTool);
  if (enabled.memory) defs.push(...memoryTools);
  if (enabled.skills) defs.push(...skillTools);
  if (enabled['chat-search']) defs.push(chatSearchTool);
  if (enabled.subagents) defs.push(...subagentTools);
  if (enabled.sandbox) defs.push(sandboxTool);
  if (enabled.mcp && Array.isArray(enabled.mcpTools)) defs.push(...enabled.mcpTools);
  if (enabled.appLinks?.length) defs.push(...appTools(enabled.appLinks));
  return defs;
}

/**
 * Executes one model-requested tool call and returns `{ text, summary }`.
 */
export async function executeTool(name, rawArgs, { dataDir, enabled = {}, signal, tables, research=false, brief, modelKind, memory, skills, mcp, subagents, sandbox, parentChatId, source, searchChats } = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const tool = String(name || '').trim();
  if (['remember','recall','forget'].includes(tool)) {
    if (!enabled.memory) throw new Error('Memory is disabled in Plugins.');
    return memoryToolResult(tool, args, memory);
  }
  if (['list_skills','load_skill'].includes(tool)) {
    if (!enabled.skills) throw new Error('Skills are disabled in Plugins.');
    return skillToolResult(tool, args, skills);
  }
  if (tool === 'search_chats') {
    if (!enabled['chat-search'] || !searchChats) throw new Error('Past chats are disabled in Plugins.');
    return searchChats(args);
  }
  if (['spawn_subagent','list_subagents','subagent_result'].includes(tool)) {
    if (!enabled.subagents) throw new Error('Subagents are disabled in Plugins.');
    return subagentToolResult(tool, args, subagents, { signal, parentChatId, source,background:modelKind==='gguf' });
  }
  if (tool === 'sandbox_exec') {
    if (!enabled.sandbox) throw new Error('Sandbox is disabled in Plugins.');
    if (!sandbox) throw new Error('Sandbox is not ready.');
    return sandbox.run(await sanitizeSandboxArgs(args), { signal });
  }
  if (tool.startsWith('mcp__')) {
    if (!enabled.mcp) throw new Error('MCP servers are disabled in Plugins.');
    if (!mcp) throw new Error('MCP servers are not ready.');
    if (!Array.isArray(enabled.mcpTools) || !enabled.mcpTools.some(def => def.function?.name === tool)) {
      throw new Error('That MCP tool is not available. Enable and refresh its server in Agent Hub.');
    }
    return mcp.call(tool, args, { signal });
  }
  if(tool==='convert_time' && enabled.calculator)return clockResult(args);
  if (tool==='calculate' && enabled.calculator) {
    const answer=typeof args.expression==='string' && mathAnswer(args.expression);
    if (!answer) throw new Error('Unsupported calculation. Check the expression, units or zero divisor.');
    const text=answer.replaceAll('**','');
    return {text,summary:'Calculated '+text};
  }
  if (tool === 'run_javascript' && enabled.code) return runCode(args.code,signal,enabled.analysis ? tables : undefined);
  if (fileTools.some(def => def.function.name === tool)) {
    if (!enabled.workspace) throw new Error('Workspace files are disabled in Plugins.');
    return fileAction(tool, args, dataDir,undefined,signal,brief,modelKind);
  }

  if (tool === 'web_search' || tool === 'search_web' || tool === 'online_search') {
    if (!enabled['web-search']) throw new Error('Online Search is disabled in Plugins.');
    const query = String(args.query ?? args.q ?? args.text ?? '').trim();
    const limit = Math.max(1, Math.min(8, Number(args.limit) || 5));
    const results = await searchWeb(query, { limit, signal });
    return { results, text: formatSearchResults(results, query), summary: 'Searched the web for "' + query.slice(0, 60) + '"' };
  }

  if (tool === 'fetch_page' || tool === 'read_page' || tool === 'open_url') {
    if (!enabled['web-search']) throw new Error('Online Search is disabled in Plugins.');
    const url = String(args.url ?? args.link ?? '').trim();
    const maxChars = Math.max(500, Math.min(research?80000:20000, Number(args.max_chars ?? args.maxChars) || 8000));
    const page = await fetchWebPage(url, { maxChars, signal, research });
    const header = (page.title ? '# ' + page.title + '\n' : '') + 'Source: ' + page.url + '\n\n';
    return { page, text: header + page.text, summary: 'Read ' + (page.title || page.url).slice(0, 70) };
  }

  const computerAliases = {
    computer_screenshot: 'screenshot',
    computer_take_screenshot: 'screenshot',
    computer_windows: 'windows',
    computer_list_windows: 'windows',
    computer_focus: 'focus',
    computer_click: 'click',
    computer_move: 'move',
    computer_type: 'type',
    computer_key: 'key',
    computer_press_key: 'key'
  };
  if (Object.hasOwn(computerAliases, tool)) {
    if (!enabled['computer-use']) throw new Error('Computer Use is disabled in Plugins.');
    if (!dataDir) throw new Error('Computer Use is not available without a data folder.');
    const action = computerAliases[tool];
    const params = {};
    if (['click','type','key'].includes(action)) {
      params.pid = args.pid;
      params.windowTitle = args.windowTitle;
    }
    if (action === 'focus') params.title = args.title ?? args.window ?? args.target ?? '';
    if (action === 'click') {
      if (args.x !== undefined) params.x = args.x;
      if (args.y !== undefined) params.y = args.y;
      if (args.button) params.button = args.button;
      if (args.double || args.count === 2) params.double = true;
    }
    if (action === 'move') {
      params.x = args.x;
      params.y = args.y;
    }
    if (action === 'type') params.text = args.text ?? args.content ?? '';
    if (action === 'key') params.keys = args.keys ?? args.key ?? args.combo ?? args.shortcut ?? '';
    const result = await runComputerAction(action, params, { dataDir });
    {
      const { path: _hidden, ...rest } = result;
      void _hidden;
      return { text: result.text || JSON.stringify(rest), summary: 'Computer Use: ' + action, result: rest };
    }
  }

  throw new ComputerError('Unknown tool "' + tool + '".');
}

export function parseToolArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw ?? '').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
