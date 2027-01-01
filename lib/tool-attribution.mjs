// Cause evidence is independent of the recorded host outcome.
export const failureCategories = [
  ['文件修改保护', 'File edit protection', ['FS_NOT_OBSERVED', 'FS_STALE_VERSION', 'HOST_WORKTREE_GUARD',
    'FS_PATCH_MISMATCH', 'PATCH_SYMLINK_SOURCE', 'OFFICE_SOURCE_CHANGED', 'STALE_SNAPSHOT']],
  ['文件与编辑目标', 'Files and edit targets', ['FS_NOT_FOUND', 'FS_NOT_TEXT', 'FS_EDIT_NOT_FOUND', 'COMMAND_FILE_BUSY',
    'FS_NOT_REGULAR_FILE', 'FS_AMBIGUOUS_EDIT', 'FS_REPLACE_FAILED', 'FS_ALREADY_EXISTS', 'FS_TOO_LARGE',
    'FS_NOT_DIRECTORY', 'FS_SAME_TARGET', 'FS_IO_ERROR', 'PATCH_SYNTAX', 'OFFICE_INVALID_DOCUMENT',
    'OFFICE_UNSUPPORTED_FORMAT', 'OFFICE_INPUT_TOO_LARGE', 'OFFICE_OUTPUT_TOO_LARGE', 'OFFICE_CONVERSION_FAILED',
    'OFFICE_INVALID_OUTPUT', 'OFFICE_INVALID_REQUEST']],
  ['服务与访问', 'Services and access', ['SESSION_QUERY_PERSISTENCE_FAILED', 'SEARCH_FAILED', 'WEB_UNSUPPORTED_CONTENT_TYPE',
    'WEB_PROVIDER_ERROR', 'WEB_REDIRECT_BLOCKED', 'COMMAND_APP_SERVER_EXITED', 'COMMAND_RESPONSE_BODY_UNAVAILABLE',
    'COMMAND_OFFLINE_DEPENDENCY', 'COMMAND_CIM_UNAVAILABLE', 'APPROVAL_UNAVAILABLE', 'TOOL_CONTEXT_UNAVAILABLE',
    'UNKNOWN_TOOL', 'TOOL_ACTIVATION_FAILED', 'browser-unavailable', 'HOST_SANDBOX_SETUP_FAILED', 'SEARCH_RAW_OUTPUT_OVERFLOW',
    'SANDBOX_UNAVAILABLE', 'SANDBOX_PREPARATION_FAILED', 'SANDBOX_ESCALATION_UNAVAILABLE', 'AUTO_REVIEW_FAILED',
    'TOOL_REGISTRY_UNAVAILABLE', 'HOST_UNSUPPORTED', 'HOST_UNAVAILABLE', 'REMOTE_SHELL_UNSUPPORTED',
    'EXEC_HOST_UNREACHABLE', 'EXEC_HOST_DISPOSED', 'EXEC_HOST_PROTOCOL_UNSUPPORTED', 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED',
    'EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'EXEC_HOST_SSH_DAEMON_INCOMPATIBLE', 'EXEC_HOST_SSH_DEPENDENCY_MISSING',
    'EXEC_HOST_SSH_HOST_KEY_UNTRUSTED', 'EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'EXEC_HOST_SSH_NODE_NOT_FOUND',
    'EXEC_HOST_SSH_NODE_UNSUPPORTED', 'EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE', 'EXEC_HOST_WORKSPACE_UNKNOWN',
    'EXEC_HOST_CWD_UNSUPPORTED', 'EXEC_HOST_COPY_FAILED', 'EXEC_HOST_SSH_COPY_FAILED', 'EXEC_HOST_RUN_FAILED',
    'EXEC_HOST_INVALID_RESULT', 'EXEC_HOST_REQUEST_REFUSED', 'EXEC_HOST_ALIAS_CONFLICT', 'EXEC_HOST_SELECTION_INVALID',
    'CODE_RUN_UNAVAILABLE', 'CODE_RESET_FAILED', 'PTC_RUNTIME_UNAVAILABLE', 'PTC_RUNTIME_CONFLICT',
    'WEB_BLOCKED_URL', 'WEB_FETCH_TOO_LARGE', 'WEB_PROVIDER_UNAVAILABLE', 'WEB_PROVIDER_AMBIGUOUS',
    'WEB_PROVIDER_CONFIGURED_MISSING', 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE', 'WEB_PROVIDER_CREDENTIAL_MISSING',
    'WEB_PROVIDER_MISCONFIGURED', 'WEB_DUPLICATE_PROVIDER',
    'NO_PROVIDER', 'DELEGATED_CALLER', 'PLAN_STATE_UNAVAILABLE', 'PLAN_NOT_ACTIVE', 'PLAN_REVISION_REQUESTED',
    'AGENT_NAME_NOT_FOUND', 'ACTIVATION_LIMIT_REACHED', 'DEPTH_EXCEEDED', 'MODEL_UNAVAILABLE', 'MODEL_SELECTION_DISABLED',
    'PRESET_UNAVAILABLE', 'PRESET_SELECTION_DISABLED', 'NOT_CONTINUABLE', 'NOT_RESUMABLE', 'CONTINUATION_UNAVAILABLE',
    'WAIT_UNAVAILABLE', 'TEAM_DISABLED', 'TEAM_STATE_CORRUPT', 'TEAM_MEMBER_NOT_FOUND', 'TEAM_TASK_NOT_FOUND',
    'TEAM_TASK_ALREADY_CLAIMED', 'TEAM_TASK_BLOCKED', 'TEAM_TASK_DELETED', 'TEAM_TASK_DEPENDENCY_CYCLE',
    'TEAM_TASK_HAS_DEPENDENTS', 'TEAM_TASK_INVALID_TRANSITION', 'TEAM_TASK_LIMIT', 'TEAM_TASK_STALE_REVISION',
    'GOAL_NOT_FOUND', 'GOAL_ALREADY_EXISTS', 'GOAL_AGENT_NOT_LIVE', 'GOAL_STALE_REVISION', 'GOAL_STATE_CORRUPT',
    'GOAL_INVALID_TRANSITION', 'GOAL_TOOL_AGENT_REQUIRED', 'GOAL_TOOL_DRIVER_REQUIRED', 'GOAL_TOOL_BLOCK_THRESHOLD',
    'GOAL_TOOL_RESUME_PAUSED', 'OFFICE_UNAVAILABLE', 'OFFICE_BUSY', 'OFFICE_UNSUPPORTED_REMOTE_WORKSPACE',
    'WORKTREE_UNAVAILABLE', 'WORKTREE_HOST_UNSUPPORTED', 'WORKTREE_NOT_A_CHECKOUT', 'WORKTREE_ALREADY_EXISTS',
    'WORKTREE_LOCKED', 'WORKTREE_NOT_ENTERED', 'WORKTREE_NOT_FOUND', 'WORKTREE_NOT_WAITING',
    'WORKTREE_NO_SESSION_WORKTREE', 'WORKTREE_SESSION_BUSY', 'WORKTREE_SESSION_STARTED', 'WORKTREE_COMMAND_FAILED',
    'WORKTREE_OUTPUT_TOO_LARGE', 'JOB_LIMIT_REACHED', 'JOB_CONTROLLER_UNAVAILABLE', 'JOB_FOREIGN_SESSION',
    'JOB_OWNER_NOT_LIVE', 'JOB_OWNER_REGISTRY_UNAVAILABLE', 'SKILL_NOT_FOUND', 'SKILL_NOT_MODEL_INVOCABLE',
    'SKILL_INVALID_DEFINITION', 'SKILL_READ_FAILED', 'SESSION_MESSAGE_ARCHIVED', 'SESSION_MESSAGE_SELF',
    'SESSION_MESSAGE_SUBAGENT_OWNED', 'LSP_UNAVAILABLE', 'APP_ACCESS_REQUIRED', 'APP_ACCESS_REVOKED',
    'SYSTEM_INPUT_UNAVAILABLE', 'SYSTEM_INPUT_APPROVAL_UNAVAILABLE', 'WINDOW_OBSCURED', 'USER_ACTIVE']],
  ['调用超时', 'Timeouts', ['TOOL_TIMEOUT', 'COMMAND_TIMEOUT', 'CODE_TIMEOUT', 'WEB_FETCH_TIMEOUT',
    'WEB_FETCH_CONNECTION_TIMEOUT', 'ASK_TIMED_OUT', 'OFFICE_TIMEOUT', 'WORKTREE_TIMEOUT',
    'PERSISTENT_BASH_TIMEOUT', 'PERSISTENT_PWSH_TIMEOUT', 'APP_ACCESS_TIMED_OUT', 'SYSTEM_INPUT_APPROVAL_TIMED_OUT']],
  ['中止与取消', 'Aborts and cancellations', ['ABORTED', 'ABORTED_BEFORE_DISPATCH', 'CODE_ABORTED', 'APPROVAL_CANCELLED',
    'WEB_ABORTED', 'ASK_CANCELLED', 'JOB_WAIT_ABORTED', 'FS_ABORTED', 'SEARCH_ABORTED', 'ASK_ABORTED',
    'SANDBOX_ESCALATION_CANCELLED', 'PLAN_REVIEW_INTERRUPTED', 'EXEC_HOST_RUN_STOPPED', 'SYSTEM_INPUT_APPROVAL_CANCELLED']],
  ['结果待确认', 'Unconfirmed outcomes', ['TOOL_OUTCOME_UNKNOWN', 'JOB_NOT_FOUND', 'COMMAND_EXTERNAL_FEEDBACK',
    'EXEC_HOST_OUTCOME_UNKNOWN', 'TEAM_TASK_PERSISTENCE_UNCONFIRMED']],
  ['代码执行失败', 'Code execution failed', ['CODE_RUN_FAILED', 'COMMAND_RUNTIME_ERROR', 'COMMAND_ENCODING_ERROR',
    'CODE_EXCEPTION', 'CODE_WORKER_EXIT', 'CODE_INVALID_OUTPUT', 'CODE_OUTPUT_LIMIT', 'CODE_PROTOCOL']],
  ['原因待确认', 'Cause unclassified', []],
  ['命令语法与参数', 'Command syntax and arguments', ['COMMAND_SYNTAX', 'COMMAND_PATTERN', 'COMMAND_ARGUMENT',
    'COMMAND_NOT_FOUND', 'CODE_SYNTAX', 'INVALID_ARGS', 'SEARCH_INVALID_PATTERN',
    'SANDBOX_ESCALATION_INVALID_ARGUMENT', 'PTC_RUNTIME_INVALID_ARGUMENT', 'WEB_INVALID_URL',
    'DUPLICATE_AGENT_NAME', 'INVALID_AGENT_NAME', 'WAIT_INVALID_TIMEOUT', 'TEAM_INVALID_ARGUMENT',
    'TEAM_INVALID_CONFIG', 'TEAM_INVALID_WRITE_SCOPE', 'GOAL_INVALID_BLOCK_REASON', 'GOAL_INVALID_EDIT',
    'GOAL_INVALID_MAX_ROUNDS', 'GOAL_INVALID_OBJECTIVE', 'GOAL_TOOL_INVALID_UPDATE', 'WORKTREE_INVALID_ARGUMENT']],
  ['权限受阻', 'Access denied', ['COMMAND_PERMISSION', 'TOOL_PERMISSION', 'CODE_SANDBOX_UNAVAILABLE', 'APPROVAL_REJECTED',
    'FS_SANDBOX_DENIED', 'SANDBOX_DENIED', 'FS_PERMISSION_DENIED', 'SANDBOX_ESCALATION_REJECTED',
    'AUTO_REVIEW_DENIED', 'HOST_NOT_ALLOWED', 'MODEL_ROUTE_NOT_ALLOWED', 'PRESET_NOT_ALLOWED',
    'TEAM_LEAD_REQUIRED', 'TEAM_TASK_UNAUTHORIZED', 'GOAL_TOOL_AUTHORITY_REQUIRED',
    'APP_ACCESS_DENIED', 'SYSTEM_INPUT_DENIED']],
  ['连接失败', 'Connection failures', ['COMMAND_CONNECTION_DENIED', 'COMMAND_CONNECTION_FAILED',
    'WEB_FETCH_CERTIFICATE_INVALID', 'WEB_FETCH_CONNECTION_INTERRUPTED', 'WEB_FETCH_CONNECTION_REFUSED',
    'WEB_FETCH_DNS_FAILED', 'WEB_FETCH_NETWORK_ERROR', 'WEB_FETCH_NETWORK_UNREACHABLE']],
  ['验证未通过', 'Verification failures', ['COMMAND_TEST_FAILED']],
  ['工具接口契约', 'Tool interface contracts', ['INVALID_TOOL_OUTPUT', 'UNSUPPORTED_SCHEMA', 'INVALID_TOOL_COMPOSITION']],
  ['附件与图像', 'Attachments and images', ['TOO_MANY_IMAGES', 'IMAGES_TOO_LARGE', 'UNSUPPORTED_IMAGE_TYPE',
    'INVALID_IMAGE_BASE64', 'INVALID_IMAGE', 'IMAGE_TYPE_MISMATCH', 'IMAGE_TOO_LARGE', 'IMAGE_TOO_MANY_PIXELS',
    'IMAGE_DIMENSION_TOO_LARGE', 'IMAGE_UNSUPPORTED_FORMAT', 'IMAGE_REQUEST_TOO_LARGE', 'MODEL_DOES_NOT_SUPPORT_IMAGES',
    'INVALID_FILE_BASE64', 'INVALID_ATTACHMENT_REF', 'ATTACHMENT_CORRUPT',
    'ATTACHMENT_WRITE_FAILED', 'ATTACHMENT_NOT_FOUND', 'ATTACHMENT_READ_FAILED',
    'ATTACHMENT_PROJECTION_UNSUPPORTED', 'ATTACHMENT_FILES_UNSUPPORTED']],
];
const categories = new Map(failureCategories.flatMap(([, , codes], index) => codes.map(code => [code, index])));
export const failureCategoryIndex = code => categories.get(code) ?? 7;

export const failureLabels = {
  HOST_WORKTREE_GUARD: ['工作区隔离边界拦截', 'Worktree isolation guard'],
  INVALID_ARGS: ['调用参数不符合声明', 'Arguments do not match the tool schema'],
  SEARCH_INVALID_PATTERN: ['搜索表达式无效', 'Invalid search pattern'],
  SEARCH_RAW_OUTPUT_OVERFLOW: ['搜索返回超过上限', 'Search output exceeds its limit'],
  FS_NOT_REGULAR_FILE: ['目标不是普通文件', 'Target is not a regular file'],
  FS_AMBIGUOUS_EDIT: ['替换目标不唯一', 'Ambiguous edit target'],
  FS_REPLACE_FAILED: ['文件替换失败', 'File replacement failed'],
  HOST_SANDBOX_SETUP_FAILED: ['沙箱或权限环境准备失败', 'Sandbox or permission setup failed'],
  'browser-unavailable': ['浏览器能力不可用', 'Browser capability unavailable'],
  WEB_ABORTED: ['网页请求被中止', 'Web request aborted'],
  ASK_CANCELLED: ['交互询问已取消', 'User question cancelled'],
  JOB_WAIT_ABORTED: ['后台任务等待被中止', 'Background job wait aborted'],
  JOB_NOT_FOUND: ['后台任务身份未找到', 'Background job identity not found'],
  COMMAND_EXTERNAL_FEEDBACK: ['外部程序反馈待核对', 'External program feedback needs review'],
  APPROVAL_REJECTED: ['审批未获批准', 'Approval not granted'],
  APPROVAL_CANCELLED: ['审批已取消', 'Approval cancelled'],
  APPROVAL_UNAVAILABLE: ['审批服务或通道不可用', 'Approval service or channel unavailable'],
  TOOL_CONTEXT_UNAVAILABLE: ['工具所需运行上下文缺失', 'Required tool context unavailable'],
  UNKNOWN_TOOL: ['工具未注册或不可直接调用', 'Tool unregistered or not directly callable'],
  TOOL_ACTIVATION_FAILED: ['工具可用性判断失败', 'Tool availability check failed'],
  INVALID_TOOL_OUTPUT: ['工具返回值违反契约', 'Tool output violates its contract'],
  UNSUPPORTED_SCHEMA: ['工具声明的 Schema 不受支持', 'Tool schema is unsupported'],
  TOO_MANY_IMAGES: ['图像数量超过限制', 'Too many images'],
  IMAGES_TOO_LARGE: ['图像总量超过限制', 'Images exceed the total size limit'],
  UNSUPPORTED_IMAGE_TYPE: ['图像类型不受支持', 'Unsupported image type'],
  INVALID_IMAGE_BASE64: ['图像 Base64 无效', 'Invalid image Base64'],
  INVALID_IMAGE: ['图像内容无效', 'Invalid image'],
  IMAGE_TYPE_MISMATCH: ['图像类型与内容不符', 'Image type does not match its content'],
  IMAGE_TOO_LARGE: ['图像大小超过限制', 'Image exceeds the size limit'],
  IMAGE_TOO_MANY_PIXELS: ['图像像素数超过限制', 'Image exceeds the pixel limit'],
  IMAGE_DIMENSION_TOO_LARGE: ['图像尺寸超过限制', 'Image dimensions exceed the limit'],
  INVALID_FILE_BASE64: ['文件 Base64 无效', 'Invalid file Base64'],
  INVALID_ATTACHMENT_REF: ['附件引用无效', 'Invalid attachment reference'],
  ATTACHMENT_CORRUPT: ['附件数据损坏', 'Attachment data is corrupt'],
  ATTACHMENT_WRITE_FAILED: ['附件写入失败', 'Attachment write failed'],
  ATTACHMENT_NOT_FOUND: ['附件未找到', 'Attachment not found'],
  ATTACHMENT_READ_FAILED: ['附件读取失败', 'Attachment read failed'],
  ATTACHMENT_PROJECTION_UNSUPPORTED: ['附件投递格式不受支持', 'Attachment projection is unsupported'],
  ATTACHMENT_FILES_UNSUPPORTED: ['文件附件不受支持', 'File attachments are unsupported'],
  FS_NOT_OBSERVED: ['文件保护要求先读取', 'File guard requires an observed read'],
  FS_STALE_VERSION: ['文件版本已变化', 'File version changed'],
  FS_EDIT_NOT_FOUND: ['找不到待替换文本', 'Replacement target not found'],
  FS_NOT_FOUND: ['文件未找到', 'File not found'],
  FS_NOT_TEXT: ['文件不是文本', 'File is not text'],
  SESSION_QUERY_PERSISTENCE_FAILED: ['历史记录读取失败', 'Could not read session history'],
  TOOL_TIMEOUT: ['工具调用超时', 'Tool call timed out'],
  CODE_RUN_FAILED: ['代码执行失败', 'Code execution failed'],
  SEARCH_FAILED: ['搜索失败', 'Search failed'],
  WEB_UNSUPPORTED_CONTENT_TYPE: ['网页内容类型不支持', 'Unsupported web content type'],
  WEB_PROVIDER_ERROR: ['网页服务报错', 'Web provider error'],
  WEB_REDIRECT_BLOCKED: ['网页重定向受阻', 'Web redirect blocked'],
  ABORTED: ['执行中止', 'Aborted'],
  ABORTED_BEFORE_DISPATCH: ['调度前取消', 'Cancelled before dispatch'],
  TOOL_OUTCOME_UNKNOWN: ['宿主报告结果未知', 'Host reports an unknown outcome'],
  COMMAND_SYNTAX: ['脚本语法错误', 'Shell syntax error'],
  COMMAND_PATTERN: ['搜索表达式无效', 'Invalid search pattern'],
  COMMAND_ARGUMENT: ['命令参数错误', 'Invalid command arguments'],
  COMMAND_NOT_FOUND: ['命令未找到', 'Command not found'],
  COMMAND_PERMISSION: ['程序访问被拒绝', 'Program access denied'],
  TOOL_PERMISSION: ['工具访问被拒绝', 'Tool access denied'],
  COMMAND_CONNECTION_DENIED: ['连接受权限限制', 'Connection blocked by permissions'],
  COMMAND_CONNECTION_FAILED: ['程序连接失败', 'Program connection failed'],
  COMMAND_ENCODING_ERROR: ['程序编码错误', 'Program encoding error'],
  COMMAND_TEST_FAILED: ['验证未通过', 'Verification failed'],
  COMMAND_RUNTIME_ERROR: ['子程序报错', 'Child program error'],
  COMMAND_TIMEOUT: ['子程序等待超时', 'Child program timed out'],
  COMMAND_FILE_BUSY: ['文件被其他进程占用', 'File in use by another process'],
  COMMAND_APP_SERVER_EXITED: ['App Server 在读取完成前退出', 'App Server exited before the read completed'],
  COMMAND_RESPONSE_BODY_UNAVAILABLE: ['浏览器响应正文已被清除', 'Browser response body evicted'],
  COMMAND_OFFLINE_DEPENDENCY: ['离线缓存缺少依赖包', 'Dependency missing from offline store'],
  COMMAND_CIM_UNAVAILABLE: ['无法访问 CIM 资源', 'CIM resource inaccessible'],
  LOOKUP_NO_MATCH: ['疑似搜索未命中', 'Likely no search matches'],
  LOOKUP_COMMAND: ['疑似未找到命令', 'Command lookup may have found nothing'],
  UNCLASSIFIED_OUTPUT: ['有返回，原因待确认', 'Output present, cause unclassified'],
  NO_OUTPUT: ['无文字返回', 'No text output'],
  CODE_SYNTAX: ['程序语法或转换失败', 'Program syntax or transform failed'],
  CODE_EXCEPTION: ['程序抛出异常', 'Program exception'],
  CODE_TIMEOUT: ['程序运行预算到期', 'Program execution budget expired'],
  CODE_ABORTED: ['程序运行被中止', 'Program run aborted'],
  CODE_WORKER_EXIT: ['程序运行环境退出', 'Program worker exited'],
  CODE_INVALID_OUTPUT: ['程序返回值不符合 JSON 契约', 'Program result is not lossless JSON'],
  CODE_OUTPUT_LIMIT: ['程序输出超过运行时上限', 'Program output limit exceeded'],
  CODE_PROTOCOL: ['程序运行时协议错误', 'Program runtime protocol error'],
  CODE_SANDBOX_UNAVAILABLE: ['程序所需沙箱不可用', 'Required program sandbox unavailable'],
  FS_SANDBOX_DENIED: ['文件访问被沙箱拦截', 'File access blocked by sandbox'],
  SANDBOX_DENIED: ['操作被沙箱拦截', 'Operation blocked by sandbox'],
  SANDBOX_UNAVAILABLE: ['沙箱执行环境不可用', 'Sandbox environment unavailable'],
  SANDBOX_PREPARATION_FAILED: ['沙箱准备失败', 'Sandbox preparation failed'],
  SANDBOX_ESCALATION_REJECTED: ['沙箱提权申请被拒绝', 'Sandbox escalation rejected'],
  SANDBOX_ESCALATION_CANCELLED: ['沙箱提权审批已取消', 'Sandbox escalation cancelled'],
  SANDBOX_ESCALATION_UNAVAILABLE: ['沙箱提权审批不可用', 'Sandbox escalation unavailable'],
  SANDBOX_ESCALATION_INVALID_ARGUMENT: ['沙箱提权参数无效', 'Invalid sandbox escalation arguments'],
  AUTO_REVIEW_DENIED: ['自动审核策略拒绝', 'Auto-review policy denied'],
  AUTO_REVIEW_FAILED: ['自动审核执行失败', 'Auto-review execution failed'],
  PATCH_SYNTAX: ['补丁语法无效', 'Invalid patch syntax'],
  PATCH_SYMLINK_SOURCE: ['补丁拒绝修改符号链接', 'Patch refuses symlink target'],
  FS_PATCH_MISMATCH: ['补丁上下文未匹配', 'Patch context mismatch'],
  FS_PERMISSION_DENIED: ['文件系统权限被拒绝', 'Filesystem permission denied'],
  FS_ALREADY_EXISTS: ['目标文件已存在', 'Target file already exists'],
  FS_TOO_LARGE: ['文件体积超过限制', 'File exceeds size limit'],
  FS_NOT_DIRECTORY: ['目标路径不是目录', 'Target path is not a directory'],
  FS_SAME_TARGET: ['源路径与目标路径相同', 'Source and target paths are the same'],
  FS_IO_ERROR: ['文件读写 I/O 错误', 'Filesystem I/O error'],
  FS_ABORTED: ['文件操作被中止', 'File operation aborted'],
  IMAGE_UNSUPPORTED_FORMAT: ['图像格式不受支持', 'Unsupported image format'],
  IMAGE_REQUEST_TOO_LARGE: ['图像请求体超过限制', 'Image request exceeds limit'],
  MODEL_DOES_NOT_SUPPORT_IMAGES: ['当前模型不支持图像输入', 'Model does not support images'],
  TOOL_REGISTRY_UNAVAILABLE: ['工具注册表不可用', 'Tool registry unavailable'],
  INVALID_TOOL_COMPOSITION: ['工具组合无效', 'Invalid tool composition'],
  HOST_UNSUPPORTED: ['执行宿主不支持该能力', 'Execution host unsupported'],
  HOST_UNAVAILABLE: ['执行宿主不可用', 'Execution host unavailable'],
  HOST_NOT_ALLOWED: ['执行宿主未被策略允许', 'Execution host not allowed'],
  REMOTE_SHELL_UNSUPPORTED: ['远端宿主不支持该 Shell', 'Remote shell unsupported'],
  EXEC_HOST_UNREACHABLE: ['远端执行宿主不可达', 'Execution host unreachable'],
  EXEC_HOST_DISPOSED: ['执行宿主连接已关闭', 'Execution host disposed'],
  EXEC_HOST_PROTOCOL_UNSUPPORTED: ['执行宿主协议不受支持', 'Execution host protocol unsupported'],
  EXEC_HOST_DAEMON_UPGRADE_REQUIRED: ['远端宿主守护进程需升级', 'Execution host daemon upgrade required'],
  EXEC_HOST_SSH_BOOTSTRAP_FAILED: ['SSH 宿主引导失败', 'SSH host bootstrap failed'],
  EXEC_HOST_SSH_DAEMON_INCOMPATIBLE: ['SSH 守护进程版本不兼容', 'SSH daemon incompatible'],
  EXEC_HOST_SSH_DEPENDENCY_MISSING: ['SSH 宿主缺少依赖', 'SSH host dependency missing'],
  EXEC_HOST_SSH_HOST_KEY_UNTRUSTED: ['SSH 宿主公钥不受信任', 'SSH host key untrusted'],
  EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED: ['SSH 远端 Node 引导失败', 'SSH Node bootstrap failed'],
  EXEC_HOST_SSH_NODE_NOT_FOUND: ['SSH 远端未找到 Node', 'SSH Node not found'],
  EXEC_HOST_SSH_NODE_UNSUPPORTED: ['SSH 远端 Node 版本不受支持', 'SSH Node version unsupported'],
  EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE: ['远端工作区策略不可用', 'Remote workspace policy unavailable'],
  EXEC_HOST_WORKSPACE_UNKNOWN: ['远端工作区身份未知', 'Remote workspace unknown'],
  EXEC_HOST_CWD_UNSUPPORTED: ['执行宿主不支持该工作目录', 'Execution host working directory unsupported'],
  EXEC_HOST_COPY_FAILED: ['执行宿主文件传输失败', 'Execution host file copy failed'],
  EXEC_HOST_SSH_COPY_FAILED: ['SSH 文件传输失败', 'SSH file copy failed'],
  EXEC_HOST_RUN_FAILED: ['执行宿主运行失败', 'Execution host run failed'],
  EXEC_HOST_RUN_STOPPED: ['执行宿主运行被停止', 'Execution host run stopped'],
  EXEC_HOST_INVALID_RESULT: ['执行宿主返回格式无效', 'Invalid execution host result'],
  EXEC_HOST_OUTCOME_UNKNOWN: ['执行宿主运行结果未知', 'Execution host outcome unknown'],
  EXEC_HOST_REQUEST_REFUSED: ['执行宿主拒绝请求', 'Execution host request refused'],
  EXEC_HOST_ALIAS_CONFLICT: ['执行宿主别名冲突', 'Execution host alias conflict'],
  EXEC_HOST_SELECTION_INVALID: ['执行宿主选择无效', 'Invalid execution host selection'],
  CODE_RUN_UNAVAILABLE: ['代码执行模式不可用', 'Code run unavailable'],
  CODE_RESET_FAILED: ['程序运行环境重置失败', 'Program environment reset failed'],
  PTC_RUNTIME_UNAVAILABLE: ['PTC 运行时不可用', 'PTC runtime unavailable'],
  PTC_RUNTIME_CONFLICT: ['PTC 运行时配置冲突', 'PTC runtime conflict'],
  PTC_RUNTIME_INVALID_ARGUMENT: ['PTC 运行时参数无效', 'Invalid PTC runtime argument'],
  WEB_FETCH_CERTIFICATE_INVALID: ['网页 TLS 证书无效', 'Invalid TLS certificate'],
  WEB_FETCH_CONNECTION_INTERRUPTED: ['网页连接中断', 'Web connection interrupted'],
  WEB_FETCH_CONNECTION_REFUSED: ['网页连接被拒绝', 'Web connection refused'],
  WEB_FETCH_CONNECTION_TIMEOUT: ['网页连接超时', 'Web connection timed out'],
  WEB_FETCH_DNS_FAILED: ['网页域名解析失败', 'Web DNS lookup failed'],
  WEB_FETCH_NETWORK_ERROR: ['网页网络错误', 'Web network error'],
  WEB_FETCH_NETWORK_UNREACHABLE: ['目标网络不可达', 'Web network unreachable'],
  WEB_FETCH_TIMEOUT: ['网页读取超时', 'Web fetch timed out'],
  WEB_FETCH_TOO_LARGE: ['网页响应超过大小限制', 'Web response too large'],
  WEB_BLOCKED_URL: ['目标网址被策略阻止', 'URL blocked by policy'],
  WEB_INVALID_URL: ['网址格式无效', 'Invalid URL'],
  WEB_PROVIDER_UNAVAILABLE: ['网页服务提供方不可用', 'Web provider unavailable'],
  WEB_PROVIDER_AMBIGUOUS: ['网页服务提供方配置不唯一', 'Ambiguous web provider'],
  WEB_PROVIDER_CONFIGURED_MISSING: ['已配置的网页提供方缺失', 'Configured web provider missing'],
  WEB_PROVIDER_CONFIGURED_UNAVAILABLE: ['已配置的网页提供方不可用', 'Configured web provider unavailable'],
  WEB_PROVIDER_CREDENTIAL_MISSING: ['网页服务缺少凭据', 'Web provider credentials missing'],
  WEB_PROVIDER_MISCONFIGURED: ['网页服务配置错误', 'Web provider misconfigured'],
  WEB_DUPLICATE_PROVIDER: ['网页服务提供方重复注册', 'Duplicate web provider'],
  SEARCH_ABORTED: ['文件搜索被中止', 'File search aborted'],
  ASK_ABORTED: ['交互询问被中止', 'User question aborted'],
  ASK_TIMED_OUT: ['交互询问等待超时', 'User question timed out'],
  DELEGATED_CALLER: ['子代理上下文不允许该操作', 'Operation disallowed for delegated caller'],
  NO_PROVIDER: ['缺少可用能力提供方', 'No provider available'],
  PLAN_NOT_ACTIVE: ['当前未处于计划模式', 'Plan mode is not active'],
  PLAN_REVIEW_INTERRUPTED: ['计划审阅被中断', 'Plan review interrupted'],
  PLAN_REVISION_REQUESTED: ['用户要求修订计划', 'Plan revision requested'],
  PLAN_STATE_UNAVAILABLE: ['计划模式状态不可用', 'Plan mode state unavailable'],
  AGENT_NAME_NOT_FOUND: ['未找到指定名称的子代理', 'Subagent name not found'],
  DUPLICATE_AGENT_NAME: ['子代理名称重复', 'Duplicate subagent name'],
  INVALID_AGENT_NAME: ['子代理名称无效', 'Invalid subagent name'],
  DEPTH_EXCEEDED: ['子代理委派深度超限', 'Subagent delegation depth exceeded'],
  ACTIVATION_LIMIT_REACHED: ['子代理并发数量达到上限', 'Subagent activation limit reached'],
  MODEL_ROUTE_NOT_ALLOWED: ['目标模型路由未被允许', 'Model route not allowed'],
  MODEL_SELECTION_DISABLED: ['子代理模型选择已关闭', 'Subagent model selection disabled'],
  MODEL_UNAVAILABLE: ['目标模型不可用', 'Model unavailable'],
  PRESET_NOT_ALLOWED: ['目标预设未被允许', 'Preset not allowed'],
  PRESET_SELECTION_DISABLED: ['预设选择已关闭', 'Preset selection disabled'],
  PRESET_UNAVAILABLE: ['目标预设不可用', 'Preset unavailable'],
  NOT_CONTINUABLE: ['子代理不可继续对话', 'Subagent is not continuable'],
  NOT_RESUMABLE: ['子代理不可恢复运行', 'Subagent is not resumable'],
  CONTINUATION_UNAVAILABLE: ['子代理续接服务不可用', 'Subagent continuation unavailable'],
  WAIT_INVALID_TIMEOUT: ['等待超时参数无效', 'Invalid wait timeout'],
  WAIT_UNAVAILABLE: ['等待子代理服务不可用', 'Wait service unavailable'],
  TEAM_DISABLED: ['团队任务板已禁用', 'Team task board disabled'],
  TEAM_INVALID_ARGUMENT: ['团队任务参数无效', 'Invalid team task argument'],
  TEAM_INVALID_CONFIG: ['团队任务配置无效', 'Invalid team configuration'],
  TEAM_INVALID_WRITE_SCOPE: ['团队任务写入范围无效', 'Invalid team write scope'],
  TEAM_LEAD_REQUIRED: ['该操作需要团队负责人权限', 'Team lead authority required'],
  TEAM_MEMBER_NOT_FOUND: ['未找到团队成员', 'Team member not found'],
  TEAM_STATE_CORRUPT: ['团队任务状态损坏', 'Team state corrupt'],
  TEAM_TASK_ALREADY_CLAIMED: ['团队任务已被认领', 'Team task already claimed'],
  TEAM_TASK_BLOCKED: ['团队任务被前置依赖阻塞', 'Team task blocked'],
  TEAM_TASK_DELETED: ['团队任务已被删除', 'Team task deleted'],
  TEAM_TASK_DEPENDENCY_CYCLE: ['团队任务存在循环依赖', 'Team task dependency cycle'],
  TEAM_TASK_HAS_DEPENDENTS: ['团队任务仍被其他任务依赖', 'Team task has dependents'],
  TEAM_TASK_INVALID_TRANSITION: ['团队任务状态转换无效', 'Invalid team task transition'],
  TEAM_TASK_LIMIT: ['团队任务数量达到上限', 'Team task limit reached'],
  TEAM_TASK_NOT_FOUND: ['未找到目标团队任务', 'Team task not found'],
  TEAM_TASK_PERSISTENCE_UNCONFIRMED: ['团队任务持久化未确认', 'Team task persistence unconfirmed'],
  TEAM_TASK_STALE_REVISION: ['团队任务版本已过期', 'Team task stale revision'],
  TEAM_TASK_UNAUTHORIZED: ['无权修改该团队任务', 'Unauthorized team task change'],
  GOAL_AGENT_NOT_LIVE: ['目标关联代理未运行', 'Goal agent is not live'],
  GOAL_ALREADY_EXISTS: ['会话目标已存在', 'Session goal already exists'],
  GOAL_INVALID_BLOCK_REASON: ['目标阻塞原因无效', 'Invalid goal block reason'],
  GOAL_INVALID_EDIT: ['目标更新内容无效', 'Invalid goal edit'],
  GOAL_INVALID_MAX_ROUNDS: ['目标最大轮次无效', 'Invalid goal max rounds'],
  GOAL_INVALID_OBJECTIVE: ['目标描述无效', 'Invalid goal objective'],
  GOAL_INVALID_TRANSITION: ['目标状态转换无效', 'Invalid goal transition'],
  GOAL_NOT_FOUND: ['未找到当前会话目标', 'Session goal not found'],
  GOAL_STALE_REVISION: ['目标版本已过期', 'Goal stale revision'],
  GOAL_STATE_CORRUPT: ['目标状态数据损坏', 'Goal state corrupt'],
  GOAL_TOOL_AGENT_REQUIRED: ['目标工具需要代理上下文', 'Goal tool requires agent context'],
  GOAL_TOOL_AUTHORITY_REQUIRED: ['缺少目标管理权限', 'Goal authority required'],
  GOAL_TOOL_BLOCK_THRESHOLD: ['目标阻塞阈值无效', 'Invalid goal block threshold'],
  GOAL_TOOL_DRIVER_REQUIRED: ['缺少目标驱动服务', 'Goal driver required'],
  GOAL_TOOL_INVALID_UPDATE: ['目标更新请求无效', 'Invalid goal update'],
  GOAL_TOOL_RESUME_PAUSED: ['目标恢复状态冲突', 'Goal resume state conflict'],
  OFFICE_BUSY: ['文档引擎正忙', 'Document engine busy'],
  OFFICE_CONVERSION_FAILED: ['文档转换失败', 'Document conversion failed'],
  OFFICE_INPUT_TOO_LARGE: ['输入文档超过大小限制', 'Input document too large'],
  OFFICE_INVALID_DOCUMENT: ['文档内容损坏或无效', 'Invalid document'],
  OFFICE_INVALID_OUTPUT: ['文档输出结果无效', 'Invalid document output'],
  OFFICE_INVALID_REQUEST: ['文档处理参数无效', 'Invalid document request'],
  OFFICE_OUTPUT_TOO_LARGE: ['输出文档超过大小限制', 'Output document too large'],
  OFFICE_SOURCE_CHANGED: ['源文档在处理期间发生变化', 'Source document changed'],
  OFFICE_TIMEOUT: ['文档处理超时', 'Document processing timed out'],
  OFFICE_UNAVAILABLE: ['文档处理引擎不可用', 'Document engine unavailable'],
  OFFICE_UNSUPPORTED_FORMAT: ['文档格式不受支持', 'Unsupported document format'],
  OFFICE_UNSUPPORTED_REMOTE_WORKSPACE: ['远端工作区不支持文档处理', 'Document tools unsupported on remote workspace'],
  WORKTREE_ALREADY_EXISTS: ['目标工作树已存在', 'Worktree already exists'],
  WORKTREE_COMMAND_FAILED: ['工作树 Git 命令失败', 'Worktree git command failed'],
  WORKTREE_HOST_UNSUPPORTED: ['当前宿主不支持工作树隔离', 'Worktree unsupported on host'],
  WORKTREE_INVALID_ARGUMENT: ['工作树参数无效', 'Invalid worktree argument'],
  WORKTREE_LOCKED: ['工作树已被锁定', 'Worktree is locked'],
  WORKTREE_NOT_A_CHECKOUT: ['当前目录不是 Git 检出', 'Directory is not a git checkout'],
  WORKTREE_NOT_ENTERED: ['当前未处于工作树中', 'Not inside a session worktree'],
  WORKTREE_NOT_FOUND: ['未找到目标工作树', 'Worktree not found'],
  WORKTREE_NOT_WAITING: ['工作树未处于等待状态', 'Worktree is not waiting'],
  WORKTREE_NO_SESSION_WORKTREE: ['当前会话没有工作树', 'Session has no worktree'],
  WORKTREE_OUTPUT_TOO_LARGE: ['工作树命令输出超限', 'Worktree output too large'],
  WORKTREE_SESSION_BUSY: ['工作树会话正忙', 'Worktree session busy'],
  WORKTREE_SESSION_STARTED: ['工作树会话已启动', 'Worktree session already started'],
  WORKTREE_TIMEOUT: ['工作树操作超时', 'Worktree operation timed out'],
  WORKTREE_UNAVAILABLE: ['工作树能力不可用', 'Worktree service unavailable'],
  JOB_LIMIT_REACHED: ['后台任务数量达到上限', 'Background job limit reached'],
  JOB_CONTROLLER_UNAVAILABLE: ['后台任务控制器不可用', 'Job controller unavailable'],
  JOB_FOREIGN_SESSION: ['无法操作其他会话的后台任务', 'Background job belongs to another session'],
  JOB_OWNER_NOT_LIVE: ['后台任务所属代理已停止', 'Job owner is not live'],
  JOB_OWNER_REGISTRY_UNAVAILABLE: ['后台任务归属注册表不可用', 'Job owner registry unavailable'],
  PERSISTENT_BASH_TIMEOUT: ['常驻 Bash 会话超时', 'Persistent bash session timed out'],
  PERSISTENT_PWSH_TIMEOUT: ['常驻 PowerShell 会话超时', 'Persistent PowerShell session timed out'],
  SKILL_NOT_FOUND: ['Skill 不存在或不可用', 'Skill not found or unavailable'],
  SKILL_NOT_MODEL_INVOCABLE: ['Skill 禁止模型自动调用', 'Skill is not model-invocable'],
  SKILL_INVALID_DEFINITION: ['Skill 定义格式无效', 'Invalid skill definition'],
  SKILL_READ_FAILED: ['Skill 文件读取失败', 'Skill read failed'],
  SESSION_MESSAGE_ARCHIVED: ['目标会话已归档，无法发送消息', 'Target session is archived'],
  SESSION_MESSAGE_SELF: ['不能向当前会话自身发消息', 'Cannot send session message to self'],
  SESSION_MESSAGE_SUBAGENT_OWNED: ['目标会话由子代理托管', 'Target session is owned by a subagent'],
  LSP_UNAVAILABLE: ['语言服务器不可用', 'LSP server unavailable'],
  APP_ACCESS_DENIED: ['应用访问被策略拒绝', 'Application access denied'],
  APP_ACCESS_REQUIRED: ['需要先授权目标桌面应用', 'Application access approval required'],
  APP_ACCESS_REVOKED: ['应用访问授权已撤销', 'Application access revoked'],
  APP_ACCESS_TIMED_OUT: ['应用访问授权超时', 'Application access approval timed out'],
  SYSTEM_INPUT_DENIED: ['系统级输入被拒绝', 'System input denied'],
  SYSTEM_INPUT_UNAVAILABLE: ['系统级输入能力不可用', 'System input unavailable'],
  SYSTEM_INPUT_APPROVAL_CANCELLED: ['系统输入审批已取消', 'System input approval cancelled'],
  SYSTEM_INPUT_APPROVAL_TIMED_OUT: ['系统输入审批超时', 'System input approval timed out'],
  SYSTEM_INPUT_APPROVAL_UNAVAILABLE: ['系统输入审批不可用', 'System input approval unavailable'],
  STALE_SNAPSHOT: ['界面快照已过期', 'UI snapshot is stale'],
  WINDOW_OBSCURED: ['目标窗口被遮挡', 'Target window is obscured'],
  USER_ACTIVE: ['用户正在操作桌面，暂停接管', 'User is actively using input'],
};
export const failureMessages = {
  ...Object.fromEntries(failureCategories.map(([zh, en]) => [zh, en])),
  ...Object.fromEntries(Object.values(failureLabels)),
  '退出码': 'Exit code',
  '脚本位置': 'Script location',
  '把每个完整路径作为独立参数传入': 'Pass each full path as a separate argument',
  '已归因': 'attributed',
  '候选原因': 'tentative',
  '待定位': 'unclassified',
};

function describeFailure(attribution) {
  if (!attribution) return '';
  const ui = globalThis.__trajectoryUi ?? (text => text);
  const { label, program, exitCode, evidence, site, guidance } = attribution;
  return [ui(label), program, exitCode == null ? null : ui('退出码') + ' ' + exitCode,
    site?.line ? ui('脚本位置') + ' L' + site.line + (site.column ? ':' + site.column : '') : null,
    evidence, guidance ? ui(guidance) : null].filter(Boolean).join(' · ');
}

export function summarizeFailureAttributions(attributions) {
  const counts = { confirmed: 0, candidate: 0, unclassified: 0, noOutput: 0 };
  for (const attribution of attributions) {
    if (attribution?.certainty === 'confirmed') counts.confirmed++;
    else if (attribution?.certainty === 'candidate') counts.candidate++;
    else if (attribution?.basis === 'no-output') counts.noOutput++;
    else counts.unclassified++;
  }
  return counts;
}

function describeFailureCoverage({ confirmed, candidate, unclassified, noOutput }) {
  const ui = globalThis.__trajectoryUi ?? (text => text);
  const format = new Intl.NumberFormat(globalThis.__trajectoryLocale ?? 'zh-CN');
  const total = confirmed + candidate + unclassified + noOutput;
  if (!total) return '';
  const parts = [`${format.format(confirmed)} / ${format.format(total)} ${ui('已归因')}`];
  for (const [count, label] of [[candidate, '候选原因'], [unclassified, '待定位'], [noOutput, '无文字返回']]) {
    if (count) parts.push(`${format.format(count)} ${ui(label)}`);
  }
  return parts.join(' · ');
}

export const failureViewRuntime = () => [
  ['__trajectoryFailureText', describeFailure], ['__trajectoryFailureCounts', summarizeFailureAttributions],
  ['__trajectoryFailureCoverageText', describeFailureCoverage],
].map(([name, fn]) => 'globalThis.' + name + ' = ' + fn.toString() + ';\n').join('');

export const isShellTool = name => /^(?:commandExecution|bash|pwsh|powershell|shell|terminal|exec_command|run_command)$/i.test(name ?? '');
export const isProgramTool = name => /^(?:cua_)?run_?code$/i.test(name ?? '');
export function powerShellEdition(executable) {
  const name = String(executable ?? '').trim().replace(/^["']|["']$/g, '').split(/[\\/]/).at(-1);
  if (/^pwsh(?:\.exe)?$/i.test(name)) return 'Core';
  if (/^powershell(?:\.exe)?$/i.test(name)) return 'Desktop';
  return null;
}

export function commandPowerShellEdition(command) {
  if (Array.isArray(command)) return powerShellEdition(command[0]);
  const launcher = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s"']+))(?=\s|$)/.exec(command ?? '');
  return powerShellEdition(launcher?.[1] ?? launcher?.[2] ?? launcher?.[3]);
}

// Recover exact PowerShell text only from recorded argv or a tool's explicit
// shell input. A rendered Codex command line is useful for labels, not parsing.
export function powerShellScript(command, tool, shell) {
  if (Array.isArray(command)) {
    const edition = powerShellEdition(command[0]), text = command.at(-1);
    return edition && command.length >= 3 && /^-(?:command|c)$/i.test(command.at(-2)) && typeof text === 'string'
      ? { edition, text } : null;
  }
  const recorded = powerShellEdition(shell), toolEdition = powerShellEdition(tool);
  if ((recorded || toolEdition) && typeof command === 'string') {
    return { edition: recorded ?? (toolEdition === 'Desktop' ? 'Desktop' : null), text: command };
  }
  // Bash can launch a PowerShell child with a single literal argument.
  if (typeof command === 'string' && /^bash$/i.test(tool ?? '')) {
    const match = /^(pwsh(?:\.exe)?|powershell(?:\.exe)?)(?:\s+-(?:NoProfile|NoLogo|NonInteractive))*\s+-(?:Command|c)\s+'([^']*)'\s*$/i.exec(command.trim());
    if (match) return { edition: powerShellEdition(match[1]), text: match[2] };
  }
  return null;
}

export function bashScript(command, tool, shell) {
  const isBash = value => typeof value === 'string' && /(?:^|[\\/])bash(?:\.exe)?$/i.test(value);
  if (Array.isArray(command)) {
    if (!isBash(command[0])) return null;
    for (let index = 1; index < command.length; index++) {
      const flag = command[index];
      if (typeof flag !== 'string' || flag === '--' || !/^[+-]/.test(flag)) break;
      if (/^-[a-z]*c[a-z]*$/i.test(flag)) return typeof command[index + 1] === 'string'
        ? { language: 'bash', text: command[index + 1] } : null;
      if (/^[+-][oO]$/.test(flag) || ['--rcfile', '--init-file'].includes(flag)) index++;
    }
    return null;
  }
  return typeof command === 'string' && (isBash(shell) || !shell && isBash(tool))
    ? { language: 'bash', text: command } : null;
}

export function commandScript(command, tool, shell) {
  return powerShellScript(command, tool, shell) || bashScript(command, tool, shell);
}

const decolor = text => String(text ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const sourceText = command => {
  if (Array.isArray(command)) return command.at(-1);
  if (typeof command !== 'string') return '';
  const match = commandPowerShellEdition(command) && /\s-(?:Command|c)\s+([\s\S]+)$/i.exec(command);
  return match ? match[1].replace(/^["']|["']$/g, '') : command;
};
const bounded = value => typeof value === 'string' && value.length > 32768
  ? value.slice(0, 16384) + '\n' + value.slice(-16384) : value;
const programIn = (source, name) => new RegExp('(?:^|[;|{\\r\\n])\\s*(?:&\\s*)?(?:' + name + ')(?:\\.exe)?(?=[\\s;|]|$)', 'i').test(source);
const genericCodes = new Set(['CODE_RUN_FAILED', 'TOOL_OUTCOME_UNKNOWN']);
const nativeCodeAliases = new Map([
  ['ENOENT', 'FS_NOT_FOUND'], ['EACCES', 'TOOL_PERMISSION'], ['EPERM', 'TOOL_PERMISSION'],
  ['ETIMEDOUT', 'TOOL_TIMEOUT'],
]);

function resultCode(value, text, shell) {
  if (Number.isInteger(value)) return value;
  if (!shell) return null;
  const header = /^(?:Exit code\s*[:=]?|(?:Process |Command )?exited with code)\s*(-?\d+)\b/i.exec(text);
  const footer = /(?:^|\n)(?:Command exited with code (-?\d+)|\[exit code:\s*(-?\d+)\])\s*$/i.exec(text);
  const raw = header?.[1] ?? footer?.[1] ?? footer?.[2];
  if (raw == null) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) ? number : null;
}

export function candidateAttribution(code, program, exitCode, evidence, site) {
  return { code, label: failureLabels[code][0], certainty: 'candidate', basis: 'script-and-exit',
    program, exitCode, evidence, ...(site ? { site } : {}) };
}

function jsonFailure(lines, detected) {
  for (const line of lines) {
    if (!line.startsWith('{') || line.length > 4096 || !line.includes('"error"')) continue;
    try {
      const row = JSON.parse(line);
      if (row.ok === false && row.error === 'Codex App Server exited before completing the read') {
        return detected('COMMAND_APP_SERVER_EXITED', row.error, 'Codex App Server');
      }
      if (typeof row.error === 'string' && /\b(?:timed out|timeout|ETIMEDOUT)\b/i.test(row.error)) {
        const method = /\bthread\/(?:read|items\/list|turns\/list)\b/.exec(row.error)?.[0];
        return detected('COMMAND_TIMEOUT', method ? method + ' timed out' : 'error: timed out', 'Node');
      }
    } catch {}
  }
  return null;
}

export function legacyParserDiagnostic(lines) {
  const index = lines.findIndex(line => /^\+\s*CategoryInfo\s*:\s*ParserError:/i.test(line));
  if (index < 0) return null;
  const id = /^\+\s*FullyQualifiedErrorId\s*:\s*([A-Za-z][A-Za-z0-9_]{0,80})\b/i.exec(lines[index + 1] ?? '')?.[1];
  return id ? { index, id } : null;
}

// Windows PowerShell 5.1 and Core, including localized/wrapped messages.
// Only stable identifiers are extracted; the message is not a root-cause proof.
export function powerShellDiagnosticIds(text) {
  return [...new Set([...String(text??'').matchAll(/^\s*\+\s*FullyQualifiedErrorId\s*:\s*([A-Za-z][A-Za-z0-9_.-]{0,79})(?=\s*(?:,|$))/gm)].map(match=>match[1]))];
}

// Keep the runtime's own failure kind separate from an inferred root cause.
function programFailure(runtime, detected) {
  const match = /^(?:Error:\s*)?code run failed \((exception|timeout|abort|worker-exit|invalid-output|output-limit|protocol|sandbox-unavailable)\):\s*([^\n]*)/i.exec(runtime);
  if (!match) return null;
  const kind = match[1].toLowerCase(), message = match[2].trim();
  const exception = /^(?:Error:\s*)?([A-Za-z][A-Za-z0-9]*(?:Error|Exception))\b/.exec(message)?.[1];
  const codes = { exception: /^(?:SyntaxError|IndentationError|TabError|TransformError)$/.test(exception ?? '') ? 'CODE_SYNTAX' : 'CODE_EXCEPTION',
    timeout: 'CODE_TIMEOUT', abort: 'CODE_ABORTED', 'worker-exit': 'CODE_WORKER_EXIT', 'invalid-output': 'CODE_INVALID_OUTPUT',
    'output-limit': 'CODE_OUTPUT_LIMIT', protocol: 'CODE_PROTOCOL', 'sandbox-unavailable': 'CODE_SANDBOX_UNAVAILABLE' };
  return { ...detected(codes[kind], message.slice(0, 220) || kind, 'PTC', 'runtime-kind'), runtimeKind: kind,
    ...(exception ? { exception } : {}) };
}

function failureLocation(runtime, program) {
  if (program === 'PowerShell') {
    const line = /^\s*(\d+)\s*\|/m.exec(runtime)?.[1];
    return line ? { line: Number(line), source: 'recorded-output' } : undefined;
  }
  const stack = /^\s*at\s+(?:[^()\n]*\()?((?:file:\/\/\/|[A-Z]:[\\/]|\/)[^()\n]+?\.(?:[cm]?[jt]sx?|py)):(\d+)(?::(\d+))?\)?\s*$/im.exec(runtime);
  if (stack) return { file: stack[1].slice(0, 240), line: Number(stack[2]), ...(stack[3] ? { column: Number(stack[3]) } : {}), source: 'runtime-stack' };
  const python = /^\s*File "([^"\n]+)", line (\d+)/m.exec(runtime);
  return python ? { file: python[1].slice(0, 240), line: Number(python[2]), source: 'runtime-stack' } : undefined;
}

function recordedFailure(runtime, source, shell, detected) {
  const claudeBody = runtime.replace(/^<tool_use_error>/, '').replace(/<\/tool_use_error>$/, '').trim();
  if ((claudeBody.startsWith('This session is isolated in the worktree ') &&
      /Refusing to run it|Edit the worktree copy of this file instead of the shared-checkout path/.test(claudeBody)) ||
      /^PreToolUse:[^\n]+ hook error: This session is running in an isolated git worktree at /.test(runtime)) {
    return { ...detected('HOST_WORKTREE_GUARD', claudeBody.slice(0, 220), null, 'claude-tool-result'), pattern: 'claude:worktree-boundary' };
  }
  if (/^<tool_use_error>\s*File has not been read yet\./i.test(runtime)) {
    return detected('FS_NOT_OBSERVED', 'File has not been read yet', null, 'claude-tool-result');
  }
  if (/^<tool_use_error>\s*File has been modified since read\b/i.test(runtime)) {
    return detected('FS_STALE_VERSION', 'File has been modified since read', null, 'claude-tool-result');
  }
  if (shell) {
    const node = programIn(source, 'node'), python = programIn(source, 'python(?:3)?|py'), git = programIn(source, 'git');
    const lines = runtime.split(/\r?\n/).map(line => line.trim());
    const legacyGrammar = legacyParserDiagnostic(lines);
    if (legacyGrammar || lines.some(line => /^ParserError:/i.test(line))) {
      return detected('COMMAND_SYNTAX', legacyGrammar?.id ?? 'ParserError', 'PowerShell');
    }
    const ids = powerShellDiagnosticIds(runtime);
    const argument = ids.find(id=>/^(?:NamedParameterNotFound|PositionalParameterNotFound|ParameterArgumentValidationError|ParameterBindingException|AmbiguousParameter|MissingMandatoryParameter)$/.test(id));
    if (argument) return { ...detected('COMMAND_ARGUMENT', argument, 'PowerShell'), pattern: argument };
    if (ids.includes('CommandNotFoundException')) {
      const name = /(?:The term\s+['"]([^'"]+)['"]|无法将[“"']([^”"']+)[”"'])/.exec(runtime);
      return { ...detected('COMMAND_NOT_FOUND', 'CommandNotFoundException', 'PowerShell'),
        ...(name ? { pattern: 'CommandNotFoundException:'+(name[1]??name[2]).slice(0,100) } : {}) };
    }
    if (ids.some(id=>id==='PathNotFound'||id==='FileOpenFailure')) return detected('FS_NOT_FOUND', ids.includes('PathNotFound')?'PathNotFound':'FileOpenFailure', 'PowerShell');
    const runtimeId = ids.find(id=>/^(?:ArgumentOutOfRangeException|NullArray|MethodInvocationException|InvalidOperation)$/.test(id));
    if (runtimeId) return {...detected('COMMAND_RUNTIME_ERROR',runtimeId,'PowerShell'),pattern:runtimeId};
    if (/\b(?:error TS\d+):/m.test(runtime)) {
      const code=/\berror (TS\d+):/.exec(runtime)[1];
      return {...detected('COMMAND_TEST_FAILED',code,'TypeScript'),pattern:code};
    }
    if (/(?:^|\n)(?:python(?:\.exe)?\s*:\s*)?Traceback \(most recent call last\):/m.test(runtime)) {
      const error = [...runtime.matchAll(/^(\w+(?:Error|Exception)):\s*(.+)$/gm)].at(-1);
      if (error) return {...detected(/^Unicode(?:Encode|Decode)Error$/.test(error[1])?'COMMAND_ENCODING_ERROR':error[1]==='PermissionError'?'COMMAND_PERMISSION':'COMMAND_RUNTIME_ERROR',error[1],'Python'),exception:error[1],pattern:error[1]};
    }
    if (/\bERR_SQLITE_ERROR\b/.test(runtime) && /(?:^|\n)(?:Error:|\s+code:)/m.test(runtime)) return detected('COMMAND_RUNTIME_ERROR','ERR_SQLITE_ERROR','SQLite');
    if (/^(?:ssh\s*:\s*)?bash:.*(?:syntax error|unexpected EOF)/m.test(runtime)) return {...detected('COMMAND_SYNTAX','Remote Bash syntax','bash'),layer:'remote-shell',pattern:'remote-bash-quoting'};
    if (/^(?:ssh\s*:\s*)?sed:.*Unmatched/m.test(runtime)) return {...detected('COMMAND_PATTERN','Unmatched grouping expression','sed'),pattern:'sed:unmatched-group'};
    if (/^(?:ssh\s*:\s*)?awk:.*(?:syntax|backslash)/m.test(runtime)) return {...detected('COMMAND_PATTERN','awk expression syntax','awk'),pattern:/backslash/.test(runtime)?'awk:backslash':'awk:syntax'};
    if (/^rg:\s*regex parse error:/im.test(runtime)) return detected('COMMAND_PATTERN', 'rg: regex parse error', 'rg');
    if (/^rg:.*\(os error (?:2|3|123)\)/im.test(runtime)) return detected('FS_NOT_FOUND', 'rg: file or path error', 'rg');
    if (/^Get-Content\s*:.*(?:cannot find|找不到|不存在)/im.test(runtime)) return detected('FS_NOT_FOUND', 'Get-Content: path not found', 'PowerShell');
    if (/^rg:.*\(os error (?:5|13)\)/im.test(runtime)) return detected('COMMAND_PERMISSION', 'rg: permission denied', 'rg');
    if (/(?:^|\n)\s*(?:\|\s*)?(?:The term .{1,400} is not recognized as a name of a cmdlet|CommandNotFoundException\b)/i.test(runtime)) {
      return detected('COMMAND_NOT_FOUND', 'CommandNotFoundException', 'PowerShell');
    }
    if (/(?:^|\n)\s*(?:[A-Za-z]+-[A-Za-z]+:\s*)?(?:Cannot bind (?:argument|parameter)|A parameter cannot be found that matches parameter name)\b/i.test(runtime)) {
      return detected('COMMAND_ARGUMENT', 'PowerShell parameter binding', 'PowerShell');
    }
    if (lines.includes('Line |') && /The process cannot access the file .{1,512} because it is being used by another process\./i.test(runtime)) {
      return detected('COMMAND_FILE_BUSY', 'File is being used by another process', 'PowerShell');
    }
    if (lines.includes('Get-CimInstance:') && lines.includes('| 无法从客户端中访问 CIM 资源。')
        || /^Get-CimInstance\s*:.*(?:无法从客户端中访问 CIM 资源|Access to a CIM resource was not available)/im.test(runtime)) {
      return detected('COMMAND_CIM_UNAVAILABLE', 'Get-CimInstance', 'PowerShell');
    }
    if (/^[A-Za-z]+-[A-Za-z]+\s*:.*Access to the path .* is denied/im.test(runtime) || ids.includes('UnauthorizedAccessException')) {
      return detected('COMMAND_PERMISSION', 'Access to the path is denied', 'PowerShell');
    }
    if (/^curl(?:\.exe)?:\s*\(\d+\)\s*(?:Failed to connect|Could not resolve host|Connection refused|Recv failure|Empty reply)/im.test(runtime)) {
      return detected('COMMAND_CONNECTION_FAILED', 'curl: connection failed', 'curl');
    }
    if (/^error connecting to [^\s]+/im.test(runtime)) {
      return detected('COMMAND_CONNECTION_FAILED', 'gh: connection failed', programIn(source, 'gh') ? 'gh' : null);
    }
    if (/^\[?ERR_PNPM_NO_OFFLINE_TARBALL\]?(?=\s|:)/m.test(runtime)) {
      return detected('COMMAND_OFFLINE_DEPENDENCY', 'ERR_PNPM_NO_OFFLINE_TARBALL', 'pnpm');
    }
    if (git) {
      if (/^fatal:.*(?:failed to connect|could not resolve host|connection refused|connection reset)/im.test(runtime)) {
        return detected('COMMAND_CONNECTION_FAILED', 'git: connection failed', 'git');
      }
      if (/^fatal:.*(?:permission denied|access is denied)/im.test(runtime)) return detected('COMMAND_PERMISSION', 'git: permission denied', 'git');
      if (/\bdiff\b[^;|\r\n]{0,120}\s--check\b/.test(source) &&
          /^.+:\d+:\s+(?:trailing whitespace|new blank line at EOF|space before tab in indent)\./m.test(runtime)) {
        return detected('COMMAND_TEST_FAILED', 'git diff --check: whitespace', 'git');
      }
    }
    if (python && /^Traceback \(most recent call last\):/m.test(runtime)) {
      const encoding = /^(Unicode(?:Encode|Decode)Error):/m.exec(runtime)?.[1];
      if (encoding) return detected('COMMAND_ENCODING_ERROR', encoding, 'Python');
      if (/^PermissionError:/m.test(runtime)) return detected('COMMAND_PERMISSION', 'PermissionError', 'Python');
    }
    if (python && /^Unexpected key\(s\) in SKILL\.md frontmatter: .+\. Allowed properties are:/m.test(runtime)) {
      return detected('COMMAND_TEST_FAILED', 'Unsupported SKILL.md frontmatter keys', 'Skill validator');
    }
    if (node || /^node:(?:internal|net|fs|events|assert)\b/m.test(runtime)) {
      const blocked = /\bconnect (?:EACCES|EPERM)\b/i.exec(runtime)?.[0];
      if (blocked) return detected('COMMAND_CONNECTION_DENIED', blocked, 'Node');
      const denied = /\b(?:listen|spawn(?:Sync)?|open|read|write) (?:EACCES|EPERM)\b/i.exec(runtime)?.[0];
      if (denied) return detected('COMMAND_PERMISSION', denied, 'Node');
      const structured = jsonFailure(lines, detected);
      if (structured) return structured;
      if (/^ToolArgsError:\s+invalid\b/m.test(runtime) && /\bcode:\s*['"]INVALID_ARGS['"]/m.test(runtime)) {
        return detected('COMMAND_ARGUMENT', 'ToolArgsError · INVALID_ARGS', 'Node');
      }
      if (/^(?:locator|page)\.\w+:.*(?:is not a valid selector|Failed to execute ['"]querySelector)/im.test(runtime)) {
        return detected('COMMAND_ARGUMENT', 'Playwright: invalid selector', 'Playwright');
      }
      if (/^(?:locator|page)\.\w+:\s+.*expected (?:string|number|boolean), got (?:object|undefined|null|number|boolean|array)\b/im.test(runtime)) {
        return detected('COMMAND_ARGUMENT', 'Playwright argument type mismatch', 'Playwright');
      }
      if (/^response\.(?:body|json|text):.*Request content was evicted from inspector cache/im.test(runtime)) {
        return detected('COMMAND_RESPONSE_BODY_UNAVAILABLE', 'Request content was evicted from inspector cache', 'Playwright');
      }
      if (/^(?:Error:\s*)?(?:locator|page)\.\w+:.*(?:timed out|timeout)\b/im.test(runtime)
          || /waiting for locator[^\n]*\n[\s\S]{0,300}timeout|timeout[^\n]*\n[\s\S]{0,300}waiting for locator/i.test(runtime)) {
        return detected('COMMAND_TIMEOUT', 'Playwright locator timeout', 'Playwright');
      }
      if (/^(?:AssertionError\b|\s*(?:✖ |not ok \d|#\s*fail\s+[1-9]))/m.test(runtime)
          || /\bnode\b[^\r\n]{0,160}\s--test\b/i.test(source) && (/\bAssertionError\b/.test(runtime) || /^FAIL\b/m.test(runtime))) {
        return detected('COMMAND_TEST_FAILED', 'Node test failure', 'Node');
      }
      if ((/^Expected values to be strictly (?:deep-equal|equal):\s*$/m.test(runtime) && /^\s*\+\s*actual\b.*-\s*expected\b/m.test(runtime))
          || (/^The expression evaluated to a falsy value:\s*$/m.test(runtime) && /^\s*assert\.(?:ok|strictEqual|deepStrictEqual)\(/m.test(runtime))) {
        return detected('COMMAND_TEST_FAILED', 'Node assertion failed', 'Node');
      }
      if (/^(?:Error|TypeError|ReferenceError|RangeError|SyntaxError)(?: \[[A-Z_]+\])?:\s+\S/m.test(runtime)
          && /(?:^|\n)\s+at (?:.*\(|file:\/\/\/|node:|\[eval\]:)/m.test(runtime)) {
        return detected('COMMAND_RUNTIME_ERROR', 'Node runtime stack', 'Node');
      }
    }
    if (/^(?:TimeoutError:|Timed out\b|command timed out\b)/im.test(runtime)) {
      return detected('COMMAND_TIMEOUT', 'Timed out');
    }
  } else if (/target content not found in the file/i.test(runtime)) {
    return detected('FS_EDIT_NOT_FOUND', 'Target content not found in file');
  } else if (/^(?:File not found|file does not exist|No such file or directory|ENOENT\b|找不到文件|文件不存在)/im.test(runtime)) {
    return detected('FS_NOT_FOUND', 'File not found');
  } else if (/^(?:Permission denied|Access is denied|permission check failed for \w+|EACCES\b|EPERM\b|拒绝访问)/im.test(runtime)) {
    return detected('TOOL_PERMISSION', 'Permission denied');
  } else if (/The requested operation cannot be performed on a file with a user-mapped section open/i.test(runtime)) {
    return detected('COMMAND_FILE_BUSY', 'File locked by another process');
  } else if (/^invalid line range:/im.test(runtime)) {
    return detected('INVALID_ARGS', 'Invalid line range');
  } else if (/^(?:TimeoutError:|Timed out\b|Tool timed out\b)/im.test(runtime)) {
    return detected('TOOL_TIMEOUT', 'Timed out');
  }
  return null;
}

export function attributeToolFailure({ status, tool, output, stderr, error, exitCode, interrupted, command }) {
  if (status !== 'error') return undefined;
  const shell = isShellTool(tool);
  const text = decolor(bounded(output)).trim();
  const diagnostic = typeof stderr === 'string' ? decolor(bounded(stderr)).trim() : '';
  const message = decolor(bounded(typeof error === 'string' ? error : error?.message)).trim();
  const runtime = message && !text.includes(message) ? message + '\n' + text : text;
  const exit = resultCode(exitCode ?? error?.exitCode, text, shell);
  const exitOnly = shell && /^(?:(?:Exit code\s*[:=]?|(?:Process |Command )?exited with code)\s*-?\d+|\[exit code:\s*-?\d+\])\s*$/i.test(runtime);
  const outputRecorded = !!diagnostic || !!runtime && !exitOnly;
  const detected = (code, evidence, program, basis = 'runtime-output') => ({
    code, label: failureLabels[code][0], certainty: 'confirmed', basis, exitCode: exit,
    ...(program ? { program } : {}), evidence,
    ...(powerShellDiagnosticIds(diagnostic || runtime).length ? { diagnosticIds: powerShellDiagnosticIds(diagnostic || runtime) } : {}),
    ...(failureLocation(diagnostic || runtime, program) ? { site: failureLocation(diagnostic || runtime, program) } : {}),
  });
  const nativeCode = nativeCodeAliases.get(error?.code) ?? error?.code;
  if (categories.has(nativeCode) && !genericCodes.has(nativeCode)) {
    const missing = nativeCode==='INVALID_ARGS' && /missing required property ["']([^"']+)["']/.exec(runtime);
    return {...detected(nativeCode, error.code, null, 'native-code'),...(missing?{pattern:'missing-required:'+missing[1],evidence:'缺少必填参数 '+missing[1]}:{})};
  }
  if (interrupted === true) return detected('ABORTED', 'interrupted', null, 'native-status');
  if (shell && /^(?:Error:\s*)?sandbox-local windows-acl temp grant materialization failed/m.test(runtime)) return {...detected('HOST_SANDBOX_SETUP_FAILED','临时授权准备及清理失败','DSH'),pattern:'sandbox:temporary-grant'};
  if (shell && /^(?:Error:\s*)?SetNamedSecurityInfoW failed \(Win32 \d+\): grantWrite/m.test(runtime)) return {...detected('HOST_SANDBOX_SETUP_FAILED','SetNamedSecurityInfoW / grantWrite','DSH'),pattern:'acl:grantWrite'};
  if (/^(?:Error:\s*)?ReplaceFileW EIO \(Win32 \d+\):/m.test(runtime)) return detected('FS_REPLACE_FAILED','ReplaceFileW EIO');
  if (/^job_(?:output|kill)$/i.test(tool??'') && /^(?:Error:\s*)?unknown job\b/m.test(runtime)) return detected('JOB_NOT_FOUND','Unknown job');
  if (/^job_output$/i.test(tool??'') && /^(?:Error:\s*)?wait aborted\s*$/m.test(runtime)) return detected('JOB_WAIT_ABORTED','Wait aborted');

  if (isProgramTool(tool) && nativeCode === 'CODE_RUN_FAILED') {
    const observedProgram = programFailure(runtime, detected);
    if (observedProgram) return observedProgram;
  }

  const source = bounded(sourceText(command)) ?? '';
  const observed = (diagnostic && recordedFailure(diagnostic, source, shell, (code, evidence, program) =>
    detected(code, evidence, program, 'native-stderr'))) || recordedFailure(runtime, source, shell, detected);
  if (observed) return observed;
  if (shell && powerShellDiagnosticIds(diagnostic || runtime).includes('NativeCommandError')) return {...detected('COMMAND_EXTERNAL_FEEDBACK','NativeCommandError','PowerShell'),certainty:'candidate'};
  if (shell && exit === 1 && !outputRecorded && /^rg(?:\.exe)?[ \t]+(?:[^;|&<>(){}\r\n\x60$"']|"[^"\r\n\x60$]*"|'[^'\r\n]*')+$/i.test(source.trim())
      && !/(?:^|\s)(?:--no-messages|-s)(?=\s|$)/.test(source)) {
    return candidateAttribution('LOOKUP_NO_MATCH', 'rg', exit, 'rg · exit 1');
  }

  const code = nativeCode === 'TOOL_OUTCOME_UNKNOWN' ? nativeCode : outputRecorded ? 'UNCLASSIFIED_OUTPUT' : 'NO_OUTPUT';
  return { code, label: failureLabels[code][0], certainty: 'unknown', basis: outputRecorded ? 'unclassified-output' : 'no-output', exitCode: exit };
}

// Presentation may retain the host's more specific code for a record whose
// cause is still unknown. Candidate classifications do not enter cause totals.
export function failureCondition(attribution, nativeCode) {
  return attribution?.certainty === 'confirmed' ? attribution.code :
    typeof nativeCode === 'string' && !nativeCode.startsWith('TOOL_ERROR:') ? nativeCode : 'TOOL_ERROR';
}
