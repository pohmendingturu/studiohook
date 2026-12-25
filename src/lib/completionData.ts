export interface CompletionDatum {
  label: string;
  type: 'keyword' | 'function' | 'class' | 'variable' | 'property' | 'type' | 'text' | 'constant';
  detail: string;
  apply?: string;
}

export function normalizeSnippetTemplate(template: string): string {
  return template.replace(/\$(\d+)/g, '${$1}');
}

const words = (value: string, type: CompletionDatum['type'], detail: string): CompletionDatum[] =>
  value.split(/\s+/).filter(Boolean).map((label) => ({ label, type, detail }));
const snippets = (items: Record<string, string>, detail = 'Snippet'): CompletionDatum[] =>
  Object.entries(items).map(([label, apply]) => ({ label, apply: normalizeSnippetTemplate(apply), type: 'text', detail }));

const htmlTags = `a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset fencedframe figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q rb rp rt ruby s samp script search section select selectedcontent slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr`.split(' ');
const htmlVoidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const htmlAttrs = `accesskey autocapitalize autocorrect autofocus class contenteditable contextmenu dir draggable dropzone enterkeyhint exportparts hidden id inert inputmode is itemid itemprop itemref itemscope itemtype lang nonce part popover role slot spellcheck style tabindex title translate virtualkeyboardpolicy onabort onblur oncanplay oncanplaythrough onchange onclick oncontextmenu ondblclick ondrag ondragend ondragenter ondragleave ondragover ondragstart ondrop ondurationchange onemptied onended onerror onfocus onformchange onforminput oninput oninvalid onkeydown onkeypress onkeyup onload onloadeddata onloadedmetadata onloadstart onmousedown onmousemove onmouseout onmouseover onmouseup onmousewheel onmouseenter onmouseleave onpause onplay onplaying onprogress onratechange onreset onresize onreadystatechange onscroll onseeked onseeking onselect onshow onstalled onsubmit onsuspend ontimeupdate onvolumechange onwaiting onpointercancel onpointerdown onpointerenter onpointerleave onpointerlockchange onpointerlockerror onpointermove onpointerout onpointerover onpointerup aria-activedescendant aria-atomic aria-autocomplete aria-busy aria-checked aria-colcount aria-colindex aria-colspan aria-controls aria-current aria-describedby aria-disabled aria-dropeffect aria-errormessage aria-expanded aria-flowto aria-grabbed aria-haspopup aria-hidden aria-invalid aria-label aria-labelledby aria-level aria-live aria-modal aria-multiline aria-multiselectable aria-orientation aria-owns aria-placeholder aria-posinset aria-pressed aria-readonly aria-relevant aria-required aria-roledescription aria-rowcount aria-rowindex aria-rowspan aria-selected aria-setsize aria-sort aria-valuemax aria-valuemin aria-valuenow aria-valuetext aria-details aria-keyshortcuts`.split(' ');
const htmlTagAttributes: Record<string, string[]> = {
  a: `href target download ping rel hreflang type referrerpolicy`.split(' '),
  img: `alt src srcset crossorigin usemap ismap width height decoding loading fetchpriority referrerpolicy sizes`.split(' '),
  input: `accept alt autocomplete autofocus checked disabled form formaction height list max maxlength min multiple name pattern placeholder readonly required size src step type value width`.split(' '),
  link: `href rel media hreflang type sizes as integrity crossorigin referrerpolicy`.split(' '),
};

export function getMarkupAttributeCompletions(tagName?: string): CompletionDatum[] {
  const specific = tagName ? htmlTagAttributes[tagName.toLowerCase()] ?? [] : [];
  const attributes = [...new Set([...htmlAttrs, ...specific])];
  return attributes.map((label) => ({
    label,
    type: 'property',
    detail: specific.includes(label) ? `${tagName} Attribute` : 'Global Attribute',
    apply: `${label}="$0"`,
  }));
}

const htmlTagApply = (tag: string, htmlMode = true): string => {
  if (htmlMode && tag.toLowerCase() === 'link') return '<link rel="stylesheet" href="style.css">';
  if (htmlMode && htmlVoidTags.has(tag.toLowerCase())) return `<${tag}>`;
  return `<${tag}>$0</${tag}>`;
};
const cssProperties = `accent-color align-content align-items align-self all animation animation-delay animation-direction animation-duration animation-fill-mode animation-iteration-count animation-name animation-play-state animation-timing-function appearance aspect-ratio backdrop-filter backface-visibility background background-attachment background-blend-mode background-clip background-color background-image background-origin background-position background-repeat background-size block-size border border-bottom border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width border-collapse border-color border-image border-left border-radius border-right border-spacing border-style border-top border-width bottom box-shadow box-sizing breakpoints caption-side clear clip-path color column-count column-gap columns contain content cursor display fill filter flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap float font font-family font-size font-style font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-gap grid-row grid-template grid-template-areas grid-template-columns grid-template-rows height inline-size inset justify-content justify-items justify-self left letter-spacing line-height list-style margin margin-bottom margin-inline margin-left margin-right margin-top max-height max-width min-height min-width object-fit opacity order outline overflow overflow-x overflow-y padding padding-bottom padding-left padding-right padding-top place-content place-items pointer-events position right rotate row-gap scale text-align text-decoration text-overflow text-transform top transform transform-origin transition transition-delay transition-duration transition-property transition-timing-function translate user-select vertical-align visibility white-space width z-index`.split(' ');

const common = words('true false null undefined NaN Infinity', 'constant', 'Constant');
const data: Record<string, CompletionDatum[]> = {
  html: [...htmlTags.map((label) => ({ label, type: 'class' as const, detail: 'HTML5 Tag', apply: htmlTagApply(label) })), ...getMarkupAttributeCompletions()],
  xml: [...htmlTags.map((label) => ({ label, type: 'class' as const, detail: 'Markup Tag', apply: `<${label}>$0</${label}>` })), ...getMarkupAttributeCompletions()],
  css: [...cssProperties.map((label) => ({ label, type: 'property' as const, detail: 'Property' })), ...words('flex grid center none auto absolute relative sticky block inline inline-block hidden solid transparent inherit initial', 'constant', 'CSS Value')],
  scss: [...cssProperties.map((label) => ({ label, type: 'property' as const, detail: 'SCSS Property' })), ...words('$variable @mixin @include @extend @use @forward @function @return @if @else @each @for', 'keyword', 'SCSS')],
  less: [...cssProperties.map((label) => ({ label, type: 'property' as const, detail: 'Less Property' })), ...words('@import @media @supports @keyframes @variable .mixin', 'keyword', 'Less')],
  js: [...words('async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield', 'keyword', 'Keyword'), ...words('Array Object String Number Boolean BigInt Symbol Map Set WeakMap WeakSet Promise Date RegExp Error JSON Math Intl Reflect Proxy', 'class', 'Built-in'), ...words('console document window navigator fetch localStorage sessionStorage URL URLSearchParams FormData Headers Request Response AbortController setTimeout setInterval clearTimeout requestAnimationFrame', 'variable', 'Web API'), ...words('map filter reduce forEach find findIndex some every includes indexOf slice splice push pop shift unshift sort flat flatMap join split replace replaceAll trim startsWith endsWith toUpperCase toLowerCase then catch finally resolve reject stringify parse assign entries keys values freeze create', 'function', 'Method'), ...words('useState useEffect useMemo useCallback useRef useContext useReducer useId useTransition useDeferredValue', 'function', 'React Hook'), ...snippets({ log: 'console.log($1);$0', arrow: '($1) => {$0}', fn: 'function ${name}($1) {\n  $0\n}', imp: "import {$1} from '$2';$0" })],
  ts: [], tsx: [], jsx: [],
  py: [...words('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield', 'keyword', 'Keyword'), ...words('abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip', 'function', 'Built-in'), ...words('Exception ArithmeticError AssertionError AttributeError EOFError ImportError IndexError KeyError NameError OSError RuntimeError StopIteration SyntaxError TypeError ValueError ZeroDivisionError', 'class', 'Exception'), ...snippets({ def: 'def ${name}($1):\n    $0', class: 'class ${Name}:\n    def __init__(self$1):\n        $0', if: 'if $1:\n    $0', for: 'for ${item} in ${items}:\n    $0', with: 'with $1 as ${name}:\n    $0', try: 'try:\n    $1\nexcept ${Exception} as ${error}:\n    $0', ifmain: "if __name__ == '__main__':\n    $0" })], pyi: [],
  rs: [...words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while', 'keyword', 'Keyword'), ...words('assert assert_eq assert_ne cfg derive doc allow deny panic println print vec format include include_str include_bytes option some result ok err todo unreachable dbg', 'function', 'Macro / Built-in'), ...words('Option Result Some None Ok Err String str Vec Box Rc Arc HashMap HashSet BTreeMap BTreeSet Path PathBuf', 'type', 'Prelude Type'), ...snippets({ fn: 'fn ${name}($1)${2: -> ${Type}} {\n    $0\n}', struct: 'struct ${Name} {\n    $0\n}', enum: 'enum ${Name} {\n    $0\n}', impl: 'impl ${Type} {\n    $0\n}', match: 'match $1 {\n    $0\n}', test: '#[test]\nfn ${name}() {\n    $0\n}' }, 'Rust Snippet')],
  go: [...words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var', 'keyword', 'Keyword'), ...words('append cap clear close complex copy delete imag len make max min new panic print println real recover', 'function', 'Built-in'), ...words('Print Println Printf Errorf Sprintf Fprintf Scan Scanln', 'function', 'fmt'), ...snippets({ func: 'func ${name}($1)${2: ${Type}} {\n\t$0\n}', iferr: 'if err != nil {\n\t$0\n}', struct: 'type ${Name} struct {\n\t$0\n}' }, 'Go Snippet')],
  c: [...words('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Alignas _Atomic _Bool _Complex _Generic _Noreturn _Static_assert', 'keyword', 'C Keyword'), ...words('define include ifdef ifndef endif pragma error warning', 'keyword', 'Preprocessor'), ...words('printf fprintf sprintf snprintf scanf malloc calloc realloc free memcpy memmove memset strlen strcmp strcpy strchr fopen fclose fread fwrite exit', 'function', 'C Standard Library')],
  cpp: [...words('alignas alignof auto bool break case catch char class const constexpr continue decltype default delete do double else enum explicit export extern false float for friend if inline int long namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw try typedef typename union unsigned using virtual void volatile while', 'keyword', 'C++ Keyword'), ...words('vector string map unordered_map set unordered_set array pair tuple optional variant unique_ptr shared_ptr weak_ptr move forward sort find transform accumulate cout cin cerr endl', 'type', 'C++ Standard Library')], h: [], hpp: [],
  sh: [...words('if then else elif fi for while until do done case esac in function select time coproc local readonly declare export source return break continue shift eval exec exit trap unset set', 'keyword', 'Shell'), ...words('cd pwd echo printf read test [ alias bg bind break builtin caller command compgen complete dirs disown enable help history jobs kill logout popd pushd suspend type ulimit umask wait', 'function', 'Builtin'), ...words('grep sed awk find xargs cat less head tail sort uniq cut tr chmod chown mkdir rm cp mv touch tar gzip curl wget git ssh sudo systemctl journalctl', 'function', 'CLI')], bash: [], zsh: [],
  lua: [...words('and break do else elseif end false for function goto if in local nil not or repeat return then true until while', 'keyword', 'Keyword'), ...words('assert collectgarbage dofile error getmetatable ipairs load loadfile next pairs pcall print rawequal rawget rawlen rawset require select setmetatable tonumber tostring type xpcall', 'function', 'Standard Library'), ...words('math string table coroutine io os debug utf8', 'class', 'Library')],
  zig: [...words('addrspace align allowzero and anyframe anytype asm async await break callconv catch comptime const continue defer else enum errdefer error export extern fn for if inline linksection noalias noinline nosuspend opaque or packed pub resume return struct suspend switch test threadlocal try union unreachable usingnamespace var volatile while', 'keyword', 'Keyword'), ...words('@as @TypeOf @import @embedFile @intCast @floatCast @ptrCast @enumFromInt @intFromEnum @memcpy @memset @compileError @compileLog @branchHint @panic @src @This @alignOf @sizeOf @bitCast', 'function', 'Builtin'), ...snippets({ print: 'std.debug.print("{s}\\n", .{$1});$0' })],
  sql: [...words('select from where join inner left right full outer on as distinct group by having order asc desc limit offset insert into values update set delete create alter drop table view index database schema primary key foreign references unique not null default check constraint begin commit rollback transaction union all case when then else end exists in is null like between and or not count', 'keyword', 'SQL Keyword'), ...words('COUNT SUM AVG MIN MAX COALESCE LOWER UPPER LENGTH SUBSTRING NOW CURRENT_DATE ROUND', 'function', 'Aggregate / Function')],
  json: [...common, ...snippets({ object: '{\n  "$1": $0\n}', array: '[\n  $0\n]' }, 'JSON Structure')], yaml: [...common, ...snippets({ mapping: '$1: $0', list: '- $0' }, 'YAML Structure')], yml: [], toml: [...common, ...snippets({ section: '[$1]\n$0', array: '$1 = [$0]' }, 'TOML Structure')],
  md: [...words('Heading Link Image Table Code Fence Checklist', 'text', 'Markdown'), ...snippets({ h1: '# $0', h2: '## $0', link: '[$1]($2)$0', image: '![$1]($2)$0', table: '| $1 | $2 |\n| --- | --- |\n| $0 | |', code: '```$1\n$0\n```', checklist: '- [ ] $0' }, 'Markdown Snippet')], markdown: [],
  env: [...words('NODE_ENV PORT HOST DEBUG API_URL DATABASE_URL DATABASE_HOST DATABASE_PORT DATABASE_USER DATABASE_PASSWORD SECRET_KEY ACCESS_TOKEN LOG_LEVEL CI HOME PATH SHELL LANG TZ', 'property', 'Environment Variable'), ...common],
};

for (const alias of ['ts', 'tsx']) data[alias] = data.ts;
for (const alias of ['jsx']) data[alias] = data.js;
for (const alias of ['pyi']) data[alias] = data.py;
for (const alias of ['hpp', 'h']) data[alias] = data.cpp;
for (const alias of ['bash', 'zsh']) data[alias] = data.sh;
for (const alias of ['yml']) data[alias] = data.yaml;
for (const alias of ['markdown']) data[alias] = data.md;

export function getLanguageCompletions(fileName: string): CompletionDatum[] {
  const name = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (name === '.env' || name.startsWith('.env.')) return data.env;
  const extension = name.includes('.') ? name.split('.').pop() ?? '' : name;
  if (['tsx', 'jsx', 'html', 'htm', 'xhtml', 'xml', 'svg'].includes(extension)) return data[extension] ?? data.html;
  return data[extension] ?? [];
}

export function getEmmetCompletions(fileName: string, tagName?: string): CompletionDatum[] {
  const name = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const ext = name.split('.').pop() ?? '';
  if (/\.(?:html?|xhtml|xml|svg|jsx|tsx)$/.test(name)) {
    const htmlMode = ['html', 'htm', 'xhtml'].includes(ext);
    return [...htmlTags.map((tag) => ({ label: tag, type: 'class' as const, detail: 'Emmet Abbreviation', apply: normalizeSnippetTemplate(htmlTagApply(tag, htmlMode)) })), ...getMarkupAttributeCompletions(tagName).map((item) => ({ ...item, detail: item.detail === 'Global Attribute' ? 'HTML Attribute' : item.detail }))];
  }
  if (['css', 'scss', 'less'].includes(ext)) return cssProperties.map((label) => ({ label, type: 'property', detail: 'Emmet Abbreviation', apply: normalizeSnippetTemplate(`${label}: $0;`) }));
  return [];
}
