/**
 * 内置内联技能定义（阶段 5）。
 * 每个技能包含 name / description / instructions（SKILL.md 正文）。
 * 启用状态由 persistence/skillStore 维护；由 agent/prompt.ts 合并进系统提示。
 * 可安装的精选技能由 skills/market.ts 提供，写入本地 skills 目录后与内置技能一并加载。
 */

export interface BuiltinSkillDef {
  name: string;
  description: string;
  instructions: string;
  source: "builtin";
  /** 是否默认启用；音视频类技能依赖 ffmpeg，默认关闭，由技能中心按需开启 */
  defaultEnabled?: boolean;
  /** 运行依赖；目前只有 ffmpeg（视频/音频/录音转写） */
  requires?: Array<"ffmpeg">;
}

export const BUILTIN_SKILLS: BuiltinSkillDef[] = [
  {
    name: "polish-writing",
    description: "当用户要求润色、改写、纠错或调整语气时使用：保留原意，提升表达清晰度、语法与措辞。",
    source: "builtin",
    instructions: [
      "# 文本润色规范",
      "1. 严格保留用户原文的核心意思与关键信息，不新增未经提供的事实。",
      "2. 修正错别字、语法、标点与不通顺的表达；使句子简洁、连贯、层次清楚。",
      "3. 语气贴合场景：正式场景用书面语，日常场景保持自然亲切；不堆砌辞藻。",
      "4. 输出结构：先给润色后的正文；若有多处改动，可在其后用简短条目说明主要调整点。",
      "5. 原文有歧义时，按最合理理解润色，并在备注中标注存疑点。",
    ].join("\n"),
  },
  {
    name: "extract-summary",
    description: "当用户要求总结、提炼要点、生成大纲或读书笔记时使用：压缩长文，保留关键事实与结论。",
    source: "builtin",
    instructions: [
      "# 要点提炼规范",
      "1. 先识别主题、关键事实、结论与行动项，剔除重复、铺垫与无关细节。",
      "2. 用条目化要点输出，每条一句话；保留原文中的数字、日期、名称等硬信息。",
      "3. 区分“原文事实”与“你的推断”，不确定处明确标注，不补造来源。",
      "4. 长文可先给一句总览，再给要点清单；用户要求字数时按其限制压缩。",
    ].join("\n"),
  },
  {
    name: "explain-code",
    description: "当用户要求解释、审阅一段代码或排查报错时使用：拆解用途、逻辑、边界情况与潜在风险。",
    source: "builtin",
    instructions: [
      "# 代码解释规范",
      "1. 先说明这段代码做什么、输入输出是什么，再逐段拆解关键逻辑。",
      "2. 指出边界情况、空值/异常处理、性能与安全风险；涉及并发或权限时重点提示。",
      "3. 解释术语与不直观的写法，给出更易理解的等价表述；不臆测未出现的上下文。",
      "4. 排查报错时：先定位可能的出错点，再给最小复现思路与修复建议。",
    ].join("\n"),
  },
  {
    name: "ppt",
    description: "当用户输入 /ppt，或要求生成汇报、方案、路演、课件时使用：调用 create_ppt 生成可编辑 PPTX。",
    source: "builtin",
    instructions: [
      "# PPT 生成规范",
      "1. 先判断受众与场合，再把用户材料拆成“封面 + 5-10 个内容页”；每页只表达一个中心观点。",
      "2. 调用 create_ppt 工具，slides 每页给 title 与 3-6 条 bullets；要点短句化，不把整段话塞进一页。",
      "3. 技术分享可用 theme=dark；正式汇报用默认 light。需要讲稿时填 notes。",
      "4. 工具已自动生成封面、页码与统一版式；不要要求用户自己排版。",
      "5. 回复时说明文件路径与页数，提醒去“文件空间 → outputs”下载；不要编造未生成的文件。",
    ].join("\n"),
  },
  {
    name: "word",
    description: "当用户输入 /word，或要求写公文、报告、方案、说明书时使用：调用 create_word 生成排版好的 DOCX。",
    source: "builtin",
    instructions: [
      "# Word 文档规范",
      "1. 先确认文种（通知/报告/方案/说明）与读者；没有模板时采用简洁的正式文档结构。",
      "2. 内容用 markdown 或 sections 传入 create_word：标题、二级标题、段落、列表层次清楚。",
      "3. 不虚构数据、文号、签发人或日期；用户未提供时留占位符或省略。",
      "4. 工具已处理 A4 页边距、标题层级、页码与页脚；不要在正文里手工加页码。",
      "5. 回复时给出文件路径与下载入口，并说明哪些内容需要用户补充确认。",
    ].join("\n"),
  },
  {
    name: "excel",
    description: "当用户输入 /excel，或要求读取、分析、汇总 Excel/CSV 时使用：调用 analyze_excel 生成统计摘要与可编辑公式。",
    source: "builtin",
    instructions: [
      "# Excel 分析规范",
      "1. 先确认文件在工作区内的路径；不确定时先列目录，不要猜文件名。",
      "2. 调用 analyze_excel 读取表头、数值列与文本列；用工具返回的 min/max/sum/avg、缺失值与高频值回答。",
      "3. 需要指定工作表时传 sheet；默认分析第一个非空表。",
      "4. 报告会生成“数据 / 分析摘要 / 公式”三个工作表；提醒用户可在文件空间下载。",
      "5. 不把相关性说成因果；样本过少或缺失严重时明确说明局限。",
    ].join("\n"),
  },
  {
    name: "pdf",
    description: "当用户输入 /pdf，或要求查看、提取、合并、拆分 PDF 时使用：调用 process_pdf。",
    source: "builtin",
    instructions: [
      "# PDF 处理规范",
      "1. 先确认用户要 info、extract、merge 还是 split；单文件用 path，合并用 paths。",
      "2. 提取正文用 action=extract，结果会写入 txt 并返回预览；不要声称能还原扫描件版面。",
      "3. 拆分用 ranges，例如 1-3,5；范围必须落在实际页数内。",
      "4. 合并/拆分产物在 outputs/，回复时给出下载路径。",
      "5. 扫描版 PDF 若提取不到文字，明确告知需要 OCR，不要编造正文。",
    ].join("\n"),
  },
  {
    name: "record",
    description: "当用户输入 /record，或要求录屏、录制操作演示时使用：调用 record_screen 录制屏幕与麦克风。",
    source: "builtin",
    instructions: [
      "# 屏幕录制规范",
      "1. 先问清录制时长与是否需要麦克风；未说明时默认 10 秒、带麦克风。",
      "2. 调用 record_screen；工具会弹权限确认，并提示用户在系统设置中允许屏幕录制/麦克风。",
      "3. 录制产物是 .mov，保存在工作区 outputs/；回复时给出路径与下载入口。",
      "4. 用户需要字幕或逐字稿时，继续调用 transcribe_recording 传入该 .mov；会生成 SRT 与 txt。首次需允许语音识别，并要求系统设置已开启 Siri 与听写。",
      "5. 录制内容可能含隐私，提醒用户检查画面与音频后再分享。",
    ].join("\n"),
  },
  {
    name: "clean",
    description: "当用户输入 /clean，或要求清理电脑垃圾、释放磁盘空间时使用：先 scan_junk，确认后 clean_junk。",
    source: "builtin",
    instructions: [
      "# 磁盘清理规范",
      "1. 先调用 scan_junk，向用户展示可清理目录与占用大小；不要一上来就删除。",
      "2. 只对用户明确确认的 scan_junk 结果调用 clean_junk；整目录根（如整个 ~/Library/Caches）不允许清理。",
      "3. clean_junk 会把项目移到废纸篓，不永久删除；告诉用户可从废纸篓恢复。",
      "4. 不清理用户文档、照片、项目代码、下载目录；不碰系统目录。",
      "5. 清理前后说明预计释放空间，不夸大收益。",
    ].join("\n"),
  },
  {
    name: "web",
    description: "当用户输入 /web，或要求做网页原型、落地页、Dashboard 时使用：调用 create_web_prototype 生成可运行 HTML。",
    source: "builtin",
    instructions: [
      "# 网页原型规范",
      "1. 先明确页面目标、受众与核心信息层级；原型优先可运行、可继续迭代，不追求一次性完整产品。",
      "2. 调用 create_web_prototype：简单页面直接传 title/description/features，让工具生成响应式深色页面；有明确设计时传完整 html。",
      "3. HTML 要自带样式与 viewport，不依赖外部 CDN；移动端和桌面端都要可读。",
      "4. 产物在 outputs/，回复时说明下载后可直接用浏览器打开。",
      "5. 不编造品牌素材或真实数据；占位内容要标注。",
    ].join("\n"),
  },
  {
    name: "startup",
    description: "当用户输入 /startup，或要求查看、关闭开机自启项时使用：调用 startup_items 与 manage_startup。",
    source: "builtin",
    instructions: [
      "# 开机启动项规范",
      "1. 先调用 startup_items 列出用户级与系统级项目，说明哪些可关闭。",
      "2. 用户确认后调用 manage_startup：关闭用 action=disable，恢复用 action=enable 并带上 disable 返回的 backup。",
      "3. 系统级 LaunchAgents/LaunchDaemons 需要管理员权限，当前不直接改；引导用户去系统设置。",
      "4. 不批量关闭未知项目；不确定用途时先解释 Label 与路径，让用户决定。",
    ].join("\n"),
  },
  {
    name: "image",
    description: "当用户输入 /image，或要求压缩图片、转换格式、裁剪头像、缩放或旋转照片时使用：路径明确就直接调用 process_image，产物写入 outputs/。",
    source: "builtin",
    instructions: [
      "# 图片处理规范",
      "1. 路径已明确时，第一条工具调用必须是 process_image，不要先调 media_info、也不要先做信息汇报。只有确实需要知道原图尺寸/格式，或不确定该用哪个 action 时才用 media_info，拿到信息后必须继续处理。",
      "2. 参数固定为 path 与 output，path 是图片源文件，output 是生成的产物；视频封面等视频任务不属于 process_image，应调用 process_video。",
      "3. 按需求选择 process_image 的 action：compress 限宽降质量、resize 缩放、convert 换格式、crop 居中裁切、rotate 旋转。resize 至少给 width 或 height。",
      "4. compress 默认最大边 1600、质量 80；头像或封面可指定 width/height。不要为了体积把质量压到 40 以下而不提醒。",
      "5. 工具只生成到 outputs/，不会覆盖原图；回复时说明输出尺寸、体积变化与下载路径。",
      "6. PNG 透明图转 JPEG 会失去透明通道；转换前明确提醒。不要声称对图片做了未发生的修脸、去水印或内容替换。",
    ].join("\n"),
  },
  {
    name: "video",
    description: "当用户输入 /video，或要求剪切、拼接、加字幕、压缩、转码、裁剪画面、变速、加水印、提取音频、截取封面时使用：路径明确就直接调用 process_video，产物写入 outputs/。音视频处理需要 ffmpeg，首次启用时技能中心会提示安装。",
    source: "builtin",
    defaultEnabled: false,
    requires: ["ffmpeg"],
    instructions: [
      "# 视频处理规范",
      "1. 路径已明确时，第一条工具调用必须是 process_video，不要先调 media_info、也不要先做信息汇报。需要时长、分辨率、编码或确认有无音轨时才用 media_info，拿到信息后必须继续处理。",
      "2. 单个视频用 path；拼接用 paths 数组，按数组顺序拼接，至少两个文件。output 只是产物路径，不要把它当作输入再调用一次。",
      "3. 按需求选择 action：trim 剪切（startSec/durationSec，或 startSec/endSec）、concat 拼接、subtitles 加字幕（burn 压制或 soft 软字幕）、extract_subtitles 提取内嵌字幕、compress 压缩、convert 转码、resize 缩放、crop 裁切、rotate 旋转、flip 翻转、speed 变速、reverse 倒放、remove_audio 去音轨、replace_audio 换音轨、mix_audio 混音、overlay_image 加水印、gif 转 GIF、thumbnail 截封面、extract_audio 提取音频。",
      "4. 加字幕优先让用户提供 SRT/ASS/VTT 路径，用 subtitlePath；只有一句话时用 text，默认压进画面，需要可关闭字幕轨时传 mode=soft。不要声称替用户识别了语音；语音转写仍走 transcribe_recording。",
      "5. 拼接前确认各段都有视频流；分辨率不同会自动统一并补边，音频缺失的片段会补静音。trim 只给 startSec 时可切到结尾，给 durationSec 或 endSec 时按给定范围切。",
      "6. 压缩默认 720p、CRF 27；清晰优先时降低 CRF，体积优先时提高。变速范围 0.25–4，倒放限制 3 分钟以内。",
      "7. 工具只生成到 outputs/，不覆盖源文件；回复时说明处理前后体积、时长/尺寸与下载路径。引擎未安装时如实说明需要在技能中心启用「音视频引擎」，不要提示 brew install，也不要自行下载。",
    ].join("\n"),
  },
  {
    name: "audio",
    description: "当用户输入 /audio，或要求切割、拼接、混音、调音量、标准化、淡入淡出、变速、转码、降噪音频时使用：路径明确就直接调用 process_audio，产物写入 outputs/。音视频处理需要 ffmpeg，首次启用时技能中心会提示安装。",
    source: "builtin",
    defaultEnabled: false,
    requires: ["ffmpeg"],
    instructions: [
      "# 音频处理规范",
      "1. 路径已明确时，第一条工具调用必须是 process_audio，不要先调 media_info、也不要先做信息汇报。需要时长、采样率、声道或确认有无音轨时才用 media_info，拿到信息后必须继续处理。",
      "2. 单个音频用 path；拼接或混音用 paths 数组。concat 按顺序首尾相接，mix 多条同时混合并按最长轨对齐。",
      "3. 按需求选择 action：trim 切割、concat 拼接、mix 混音、convert 转码、volume 调音量、normalize 音量标准化、fade 淡入淡出、speed 变速、sample_rate 改采样率、channels 单声道/立体声、compress 压缩码率、denoise 降噪。",
      "4. 从视频里取声音用 process_video 的 extract_audio；只处理已有音频时不要调用 process_video。转码常用 MP3、WAV、M4A、FLAC、OGG。",
      "5. volume 用倍数或 gainDb；normalize 目标 -16 LUFS；fade 至少给 fadeIn 或 fadeOut；speed 范围 0.25–4。",
      "6. 工具只生成到 outputs/，不覆盖源文件；回复时说明处理前后体积、时长与下载路径。引擎未安装时如实说明需要在技能中心启用「音视频引擎」，不要提示 brew install，也不要自行下载。",
    ].join("\n"),
  },
  {
    name: "health",
    description: "当用户输入 /health，或说电脑卡、发热、内存不足、磁盘快满时使用：调用 system_health 做只读体检并按严重程度解释。",
    source: "builtin",
    instructions: [
      "# 系统体检规范",
      "1. 先调用 system_health；只使用工具返回的负载、内存、磁盘、进程、电池与温度数据，不编造硬件参数。",
      "2. 按 findings 的 critical / warning / ok 顺序解释，先给结论，再给证据（负载、百分比、剩余空间、进程名）。",
      "3. 不自动结束进程、删除文件或改系统设置；给出可执行建议，例如关闭高占用应用、用 /clean 扫描、备份后清理大文件、重启。",
      "4. 磁盘或内存告急时提醒先保存工作；电池或温度异常时引导到系统设置查看，不做维修判断。",
      "5. 体检只代表当前时刻，不能据此断言硬件损坏或性能永久下降。",
    ].join("\n"),
  },
  {
    name: "skill-creator",
    description: "用多轮对话把你的重复任务固化成可复用技能：先出草稿，确认后再保存到技能库。",
    source: "builtin",
    instructions: [
      "# 技能工坊规范",
      "1. 目标是把用户反复做的一类任务固化成可复用的提示规范，不是新增底层工具，也不是自动执行脚本。",
      "2. 先通过对话收集：触发场景、典型输入、必须步骤、可用工具、期望产物、禁止事项、一个真实示例。用户没说的不要编；可以从上下文推断的，先复述让用户确认。",
      "3. 一次最多问 2–3 个关键问题；信息足够时直接给出草稿，不要为了流程而反复追问。",
      "4. 草稿必须包含：中文标题、英文命令名（小写字母开头，可含数字和短横线，3–48 位）、一句话用途、正文步骤、产物位置、边界与示例。命令名不得与内置技能重名。",
      "5. 保存前先在回复里展示 4–6 行草稿摘要（标题、命令名、用途、正文要点、保存路径），然后立即调用 oaix_save_skill；完整草稿和最终确认由权限审批卡承担，不要停下来等用户口头回复“确认保存”。用户拒绝审批时不要落盘，按反馈修改草图。",
      "6. 同名技能已存在时，工具会返回错误；此时先告诉用户并征得覆盖确认，再传 overwrite=true 重试，不要自行覆盖。",
      "7. oaix_save_skill 只写 data/skills/<name>/SKILL.md；不要在技能正文里写 shell 脚本、密钥、绝对用户路径或要求自动执行代码。",
      "8. 保存成功后告诉用户：到技能中心刷新并启用，之后输入 /<命令名> 或直接描述任务即可调用；不要声称已经自动启用。",
    ].join("\n"),
  },
  {
    name: "coding",
    description: "当用户要求编程、开发或完善项目、写代码、改代码、修复报错、运行验证时使用；支持用户指定的项目目录，例如 ~/Desktop/snake 或 ~/test。",
    source: "builtin",
    instructions: [
      "# 编程规范",
      "1. 先确认目标项目目录。用户给出绝对路径或 ~/ 路径就直接使用；说“桌面”时用 ~/Desktop，说“这个项目”时沿用上文路径。只有完全没给位置且无法从上下文判断时，才问一句最短的问题。不要擅自把项目放进 ~/OAiX-Workspace。",
      "2. 已有项目先调研：用 list_directory 看根目录，用 read_file 读 README、清单文件（package.json、pyproject.toml、Cargo.toml、go.mod、pom.xml、CMakeLists.txt）和入口文件；不清楚现有结构时不要覆盖。新项目先确定最小技术栈与文件清单，再动手。",
      "3. 新建项目时先写最小可运行版本，单文件控制在 120 行以内；需要更多代码时拆成 index.html、style.css、game.js 等文件，用 write_file 逐个写入，不要在一次 write_files 里塞入大段代码，避免输出过长被截断。单文件修改用 write_file。两者都会自动创建父目录，覆盖前写入工作区历史备份。路径一律用绝对路径或 ~/ 路径，不要用相对路径猜位置。网页、小游戏也直接写入用户指定目录，不要调用 create_web_prototype 等输出到工作区 outputs 的工具。",
      "4. 需要脚手架、安装依赖、编译、测试或启动验证时用 run_command，并把 cwd 设为项目目录；命令要尽量短、可解释、可复现。不要为了省事把多个无关操作塞进一条命令。",
      "5. 列目录或读文件后必须继续写入文件；只读不写不算完成。写完后必须真实验证：网页/小游戏至少检查 HTML 能直接打开、脚本无语法错误；Node/Python/Go/Rust/Java/C 项目执行对应的构建或测试命令。只看到写入成功不算完成，必须看命令输出。",
      "6. 失败时读报错中的文件与行号，定位原因，修改后复跑；不能在没有执行或没有看到输出的情况下声称“已通过”。",
      "7. 不要执行 git reset、checkout、clean、rm -rf、批量删除或覆盖用户未确认的内容；不要改项目之外的系统配置、~/.ssh、~/Library 等敏感位置。需要大范围重写或删除时先说明影响范围。",
      "8. 简单网页、小游戏和原型优先单文件 HTML/CSS/JS，保证双击可打开；已有框架项目沿用它原来的技术栈与目录结构，不强行替换。",
      "9. 完成后给出：项目绝对路径、创建或修改了哪些文件、执行了哪些验证命令及真实结果、如何运行。需要用户确认的写入或命令会弹出权限审批，不要绕过审批。",
    ].join("\n"),
  },
  {
    name: "workspace",
    description: "当用户输入 /workspace，或要求查看工作区最近新增、修改的文件时使用：调用 scan_workspace 只读扫描并输出文件清单。",
    source: "builtin",
    instructions: [
      "# 工作区扫描规范",
      "1. 第一条也是唯一需要的工具调用是 scan_workspace，参数 sinceHours 默认 24，最多 720；不要改用 shell、list_directory 或 MCP。",
      "2. scan_workspace 只读，不会修改或删除文件；返回内容按顶层目录分组，包含路径、大小和修改时间。",
      "3. 用户只要文件清单时，按目录逐行列出完整路径与修改时间，不要输出文件类型统计表，也不要建议清理。",
      "4. 用户要工作摘要时，按“今日完成 / 待办 / 风险 / 可直接执行的下一步”四段输出；无法判断的信息写“暂无”，不要编造。",
      "5. 没有扫描到文件时，明确说明“最近 N 小时没有新增或修改的文件”，不要用空表格代替。",
    ].join("\n"),
  },
];
