# 把咪咕微调模型接进「呼噜呼噜」智能体

## 一句话结论

**不用改 agent 的任何一行代码。** 你的 `llm_config.py` 已经支持「OpenAI 兼容」供应商，
所以只要把本地模型包成 OpenAI 兼容服务，再把 `.env` 里 DeepSeek 那一档的
`base_url` 指过去即可。

---

## 一、做了什么

新增 `migu_model_server.py`（约 330 行，单文件无依赖新增）：

- 加载 `Qwen3-4B-migu-sft`（与交卷版同一份权重）
- 复刻**与交卷完全一致**的赛题提示词（字段顺序 emotion → profile → memory → response）
- 暴露 OpenAI 兼容接口：
  - `GET  /health`
  - `GET  /v1/models`
  - `POST /v1/chat/completions`（支持 `stream=true`、`response_format=json_object`）
  - `POST /migu/analyze`（额外返回 `emotion_label / user_profile / memory_refs`）
- 自带截断兜底：JSON 写一半断了也能把情绪和画像捞回来（与交卷脚本同一套逻辑）
- `MIGU_FAKE=1` 假模型模式：没有 GPU 也能联调前后端

## 二、三步接上

### 1. 在 GPU 机器上起服务

```bash
# 权重默认读 /mnt/storage/v1，可用 MIGU_MODEL_PATH 改
python migu_model_server.py
# 或者：MIGU_MODEL_PATH=/mnt/storage/v1 MIGU_PORT=8001 python migu_model_server.py
```

看到 `[migu] 就绪，device=cuda:0` 即可。首次加载约 10~20 秒。

自检：`curl http://127.0.0.1:8001/health`

### 2. 改 agent 的 `.env`（只动这 5 行）

```ini
LLM_PROVIDER=deepseek
DEEPSEEK_API_KEY=EMPTY
DEEPSEEK_BASE_URL=http://<GPU机器IP>:8001/v1
DEEPSEEK_CHAT_MODEL=Qwen3-4B-migu-sft
DEEPSEEK_JUDGE_MODEL=Qwen3-4B-migu-sft
```

之所以借用 `deepseek` 这一档，是因为 `LLM_PROVIDER` 只认 doubao / deepseek，
借用它就不用改 `llm_config.py`。代价是界面上会显示「DeepSeek」，
想改名字可以把 `PROVIDERS["deepseek"]["label"]` 改成「本地 4B」。
（API Key 随便填非空值，服务端不校验。）

### 3. 启动

```bash
python server.py          # 后端，:8000
cd frontend && npm run dev # 前端
```

## 三、两个实现细节，值得知道

**① 你的人设不会被丢掉，但也不会污染 JSON**

agent 会把很长的系统人设（身份、硬规则、深度回应法）塞进 `messages[0]`。
如果直接喂给模型，它会覆盖「只输出 JSON」这条训练约束，输出就散了。
所以服务端做了一次压平：

- 赛题提示词 → system 正文（保证字段和格式）
- agent 的人设 → 追加在 system 末尾的「【语气补充】」段（只影响称呼和语气）
- 对话历史 → 拼成 `user: ... / assistant: ...`，与训练时格式一致

**② `chat_stream` 是伪流式**

模型输出的是 JSON，边生成边解析不可行，所以服务端先生成完整结果，
再把 `response_text` 切块按 SSE 推。好处是前端打字机效果照旧，
坏处是首字延迟等于整段生成时间（4B 在 4090 上约 3~8 秒）。

## 四、可以顺手升级的地方（可选）

`server.py` 里的 `classify_emotion()` 目前是关键词规则版。
现在模型自己就能给 `emotion_label`（16 类枚举、和赛题同一套标签），
把 `chat` 换成 `chat_json` 或直接调 `/migu/analyze` 就能用真分类替换规则，
零成本提升。

## 五、联调与自检

```bash
# 服务自身（18 项，不需要 GPU）
MIGU_FAKE=1 python _test_migu_server.py

# agent 侧接线（起假服务 + 用 llm_config 真发请求）
python _test_agent_wiring.py
```

两份都已在本机跑通：`18 passed, 0 failed` / `5 passed, 0 failed`。

## 六、没有 GPU 时怎么演示

三种方案，按稳定性排序：

1. **用云端实例起真服务，录屏**（答辩最稳，视频不依赖网络和现场机器）
2. 本机跑 GGUF 量化版（Q4_K_M 约 2.5GB，CPU 约 5~8 tok/s，能对话，慢）
3. `MIGU_FAKE=1` 只演示交互流程（不能讲真话，只能走流程）

## 七、注意

- 服务是**单进程单卡**的，`:8001` 被占用时先确认没有旧进程
- 单条生成耗时 5~12 秒，前端要给「正在输入」的等待态
- `MIGU_MAX_NEW_TOKENS` 默认 1024，与交卷配置一致，改小会截断长回复
