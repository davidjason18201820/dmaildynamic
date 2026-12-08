import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  CornerDownLeft,
  FileText,
  History,
  Maximize2,
  MessageSquare,
  Minimize2,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { CustomEmailItem, useOutreach } from '../context/OutreachContext';
import { AiMemoryCategory, ChatAttachmentMeta, NavSection } from '../types/outreach';
import {
  ParsedAttachmentBatch,
  parsePersonalizedBatchFile,
  parsePersonalizedBatchFromText,
} from '../utils/personalizedBatchParser';

const VIEW_LABELS: Record<NavSection, string> = {
  today: 'Today',
  inbox: 'Inbox',
  campaigns: 'Campaigns',
  audience: 'Audience',
  senders: 'Senders',
  settings: 'Settings',
};

const MEMORY_CATEGORY_LABELS: Record<AiMemoryCategory, string> = {
  voice_tone: 'Voice & Sign-off',
  offer_icp: 'Offer & ICP',
  company_context: 'Company & Links',
  user_preference: 'Preferences',
  rule: 'Hard Rules',
  learned_fact: 'Learned Context',
};

const QUICK_PROMPTS = [
  'Who needs a reply right now?',
  'Which campaign has the best reply rate?',
  'Remember how I like my emails written',
  'Find 20 SaaS founders in Austin',
];

function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

type DrawerPanelMode = 'chat' | 'history' | 'memory';

export const AskDmailDrawer: React.FC = () => {
  const {
    askDmailOpen,
    setAskDmailOpen,
    askDmailExpanded,
    setAskDmailExpanded,
    activeNav,
    chatMessages,
    chatSessions,
    activeChatSessionId,
    aiMemories,
    chatBusy,
    sendChatCommand,
    confirmPendingAction,
    cancelPendingAction,
    undoChatAction,
    clearChatHistory,
    createNewChatSession,
    selectChatSession,
    renameChatSession,
    deleteChatSession,
    addAiMemory,
    togglePinAiMemory,
    deleteAiMemory,
    clearAiMemories,
  } = useOutreach();

  const [panelMode, setPanelMode] = useState<DrawerPanelMode>('chat');
  const [input, setInput] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [newMemoryFact, setNewMemoryFact] = useState('');
  const [newMemoryCategory, setNewMemoryCategory] = useState<AiMemoryCategory>('voice_tone');
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [confirmClearMemories, setConfirmClearMemories] = useState(false);
  const [confirmingMsgId, setConfirmingMsgId] = useState<string | null>(null);
  const [attachedBatch, setAttachedBatch] = useState<ParsedAttachmentBatch | null>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [expandedPreviewIds, setExpandedPreviewIds] = useState<Record<string, boolean>>({});

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const activeSession = chatSessions.find((s) => s.id === activeChatSessionId) ?? null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAskDmailOpen(!askDmailOpen);
        return;
      }
      if (e.key === 'Escape' && askDmailOpen) {
        e.preventDefault();
        if (panelMode !== 'chat') {
          setPanelMode('chat');
        } else {
          setAskDmailOpen(false);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && askDmailOpen && panelMode === 'chat') {
        const lastPending = [...chatMessages]
          .reverse()
          .find((m) => m.pendingConfirmation?.status === 'pending');
        if (lastPending && confirmingMsgId !== lastPending.id) {
          e.preventDefault();
          setConfirmingMsgId(lastPending.id);
          void confirmPendingAction(lastPending.id).finally(() => {
            setConfirmingMsgId((prev) => (prev === lastPending.id ? null : prev));
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [askDmailOpen, chatMessages, confirmPendingAction, confirmingMsgId, panelMode, setAskDmailOpen]);

  useEffect(() => {
    if (askDmailOpen && panelMode === 'chat') {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [askDmailOpen, panelMode, activeChatSessionId]);

  useEffect(() => {
    if (scrollRef.current && panelMode === 'chat') {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [chatMessages, chatBusy, askDmailOpen, panelMode]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(38, el.scrollHeight))}px`;
  }, [input]);

  if (!askDmailOpen) return null;

  const handleAttachFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setParsingFile(true);
    setFileError(null);
    try {
      const parsed = await parsePersonalizedBatchFile(file);
      setAttachedBatch(parsed);
      setPanelMode('chat');
      window.setTimeout(() => inputRef.current?.focus(), 40);
    } catch (err: unknown) {
      setFileError(err instanceof Error ? err.message : 'Unable to parse attached file.');
    } finally {
      setParsingFile(false);
    }
  };

  const submitMessage = async () => {
    const text = input.trim();
    if ((!text && !attachedBatch) || chatBusy || parsingFile) return;

    const currentAttachment = attachedBatch;
    setInput('');
    setAttachedBatch(null);
    setFileError(null);
    setPanelMode('chat');

    const attachmentsMeta: ChatAttachmentMeta[] | undefined = currentAttachment
      ? [
          {
            name: currentAttachment.fileName,
            kind: currentAttachment.kind,
            itemsCount: currentAttachment.items.length || currentAttachment.contactsCount,
          },
        ]
      : undefined;

    const pastedParsed =
      !currentAttachment && text ? parsePersonalizedBatchFromText(text) : { items: [], contactsCount: 0 };

    const batchItems =
      currentAttachment && currentAttachment.items.length > 0
        ? currentAttachment.items
        : pastedParsed.items.length > 0
          ? pastedParsed.items
          : undefined;

    const effectivePrompt =
      text ||
      (currentAttachment
        ? currentAttachment.items.length > 0
          ? `Queue these ${currentAttachment.items.length} personalized emails from "${currentAttachment.fileName}" verbatim so each recipient gets their exact subject and message.`
          : `Analyze the attached file "${currentAttachment.fileName}" and tell me how we should use it.`
        : '');

    const promptWithFileExcerpt =
      currentAttachment && currentAttachment.items.length === 0 && currentAttachment.rawText
        ? `${effectivePrompt}\n\n[Attached file "${currentAttachment.fileName}"]:\n${currentAttachment.rawText.slice(0, 18000)}`
        : effectivePrompt;

    await sendChatCommand(promptWithFileExcerpt, VIEW_LABELS[activeNav], {
      attachments: attachmentsMeta,
      parsedBatchItems: batchItems,
      displayContent: text || `Attached ${currentAttachment?.fileName || 'file'}`,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitMessage();
  };

  const handleNewChat = async () => {
    await createNewChatSession('New chat');
    setPanelMode('chat');
  };

  const handleSelectSession = async (sessionId: string) => {
    await selectChatSession(sessionId);
    setPanelMode('chat');
  };

  const handleSaveRename = async (sessionId: string) => {
    const clean = editingTitle.trim();
    setEditingSessionId(null);
    if (!clean) return;
    await renameChatSession(sessionId, clean);
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newMemoryFact.trim();
    if (!clean || memoryBusy) return;
    setMemoryBusy(true);
    try {
      await addAiMemory({
        category: newMemoryCategory,
        fact: clean,
        pinned: true,
      });
      setNewMemoryFact('');
    } finally {
      setMemoryBusy(false);
    }
  };

  const sortedMemories = [...aiMemories].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt);
  });

  const sortedSessions = [...chatSessions].sort(
    (a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt),
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]">
      <div
        className="flex-1"
        onClick={() => setAskDmailOpen(false)}
        aria-hidden="true"
      />
      <aside
        className={`h-full bg-[#121316] border-l border-[#23262b] flex flex-col text-[13px] text-[#e8e9eb] shadow-[-24px_0_48px_-12px_rgba(0,0,0,0.65)] transition-all duration-150 ${
          askDmailExpanded ? 'w-full max-w-[920px]' : 'w-full max-w-[460px]'
        }`}
      >
        <header className="min-h-14 pt-[env(safe-area-inset-top)] px-4 py-2 flex items-center gap-2 border-b border-[#23262b] shrink-0">
          <div className="w-6 h-6 rounded-md bg-[#c6f432] grid place-items-center text-[#0b0c0e] font-bold text-[13px] shrink-0">
            D
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="font-semibold tracking-tight text-[14px] truncate">
              {panelMode === 'history'
                ? 'Chat History'
                : panelMode === 'memory'
                  ? 'AI Memory'
                  : activeSession?.title && activeSession.title !== 'New chat'
                    ? activeSession.title
                    : 'Ask Dmail'}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => void handleNewChat()}
            title="Start a new chat"
            className="h-7 px-2.5 rounded-md border border-[#23262b] bg-[#17191d] text-[#e8e9eb] hover:border-[#343840] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-[#c6f432]" />
            <span>New</span>
          </button>

          {panelMode === 'chat' && chatMessages.length > 0 && (
            <button
              type="button"
              onClick={clearChatHistory}
              title="Clear current chat messages"
              className="w-7 h-7 rounded-md grid place-items-center text-[#5b6068] hover:bg-[#17191d] hover:text-[#e8e9eb] shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setAskDmailExpanded(!askDmailExpanded)}
            title={askDmailExpanded ? 'Collapse drawer' : 'Expand full screen'}
            className="hidden sm:grid w-7 h-7 rounded-md place-items-center text-[#8a8f98] hover:bg-[#17191d] hover:text-[#e8e9eb] shrink-0"
          >
            {askDmailExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setAskDmailOpen(false)}
            className="w-8 h-8 sm:w-7 sm:h-7 rounded-md grid place-items-center text-[#8a8f98] hover:bg-[#17191d] hover:text-[#e8e9eb] shrink-0"
            aria-label="Close Ask Dmail"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Sub-navigation bar: Chat / History / Memory + live screen context */}
        <div className="px-4 py-2 border-b border-[#23262b] bg-[#0f1013] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPanelMode('chat')}
              className={`h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                panelMode === 'chat'
                  ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                  : 'text-[#8a8f98] hover:text-[#e8e9eb]'
              }`}
            >
              <MessageSquare className="w-3 h-3" />
              <span>Chat</span>
            </button>

            <button
              type="button"
              onClick={() => setPanelMode('history')}
              className={`h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                panelMode === 'history'
                  ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                  : 'text-[#8a8f98] hover:text-[#e8e9eb]'
              }`}
            >
              <History className="w-3 h-3" />
              <span>History</span>
              {chatSessions.length > 0 && (
                <span className="tabular-nums text-[11px] text-[#8a8f98]">{chatSessions.length}</span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setPanelMode('memory')}
              className={`h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                panelMode === 'memory'
                  ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                  : 'text-[#8a8f98] hover:text-[#e8e9eb]'
              }`}
            >
              <Brain className="w-3 h-3 text-[#c6f432]" />
              <span>Memory</span>
              {aiMemories.length > 0 && (
                <span className="tabular-nums text-[11px] text-[#8a8f98]">{aiMemories.length}</span>
              )}
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-[#8a8f98] whitespace-nowrap shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#c6f432]" />
            <span>{VIEW_LABELS[activeNav]}</span>
          </div>
        </div>

        {/* PANEL 1: HISTORY */}
        {panelMode === 'history' && (
          <div className="flex-1 overflow-y-auto scroll-dark p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[#8a8f98]">
                Switch between past threads or start a fresh one. Memory stays active across all chats.
              </p>
              <button
                type="button"
                onClick={() => void handleNewChat()}
                className="h-7 px-2.5 rounded-md bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 hover:brightness-105"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New chat</span>
              </button>
            </div>

            {sortedSessions.length === 0 ? (
              <div className="my-auto text-center py-12 px-4 space-y-2">
                <p className="text-sm font-medium text-[#e8e9eb]">No saved conversations yet</p>
                <p className="text-xs text-[#8a8f98]">
                  Send a message in Chat and Dmail will organize each conversation here automatically.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {sortedSessions.map((sess) => {
                  const isActive = sess.id === activeChatSessionId;
                  const lastMsg = sess.messages[sess.messages.length - 1];
                  const isEditing = editingSessionId === sess.id;

                  return (
                    <div
                      key={sess.id}
                      className={`rounded-[10px] border p-3 transition-colors ${
                        isActive
                          ? 'bg-[#17191d] border-[#c6f432]/45'
                          : 'bg-[#15171b] border-[#23262b] hover:border-[#30343b]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        {isEditing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSaveRename(sess.id);
                            }}
                            className="flex-1 flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              autoFocus
                              onBlur={() => void handleSaveRename(sess.id)}
                              className="flex-1 h-7 px-2 rounded bg-[#0b0c0e] border border-[#2c2f35] text-xs text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleSelectSession(sess.id)}
                            className="flex-1 text-left min-w-0"
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[#e8e9eb] truncate">{sess.title}</span>
                              {isActive && (
                                <span className="text-[11px] text-[#c6f432] whitespace-nowrap shrink-0">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#8a8f98] mt-0.5 tabular-nums">
                              {formatRelativeTime(sess.updatedAt)} · {sess.messages.length}{' '}
                              {sess.messages.length === 1 ? 'message' : 'messages'}
                            </div>
                            {lastMsg && (
                              <p className="text-xs text-[#8a8f98]/90 mt-1.5 line-clamp-2">
                                {lastMsg.role === 'user' ? 'You: ' : 'Dmail: '}
                                {lastMsg.content}
                              </p>
                            )}
                          </button>
                        )}

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSessionId(sess.id);
                              setEditingTitle(sess.title);
                            }}
                            title="Rename chat"
                            className="w-7 h-7 rounded-md grid place-items-center text-[#5b6068] hover:text-[#e8e9eb] hover:bg-[#121316]"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteChatSession(sess.id)}
                            title="Delete chat"
                            className="w-7 h-7 rounded-md grid place-items-center text-[#5b6068] hover:text-[#f16b6b] hover:bg-[#121316]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* PANEL 2: MEMORY */}
        {panelMode === 'memory' && (
          <div className="flex-1 overflow-y-auto scroll-dark p-4 flex flex-col gap-4">
            <div className="space-y-1">
              <p className="text-xs text-[#8a8f98] leading-relaxed">
                Dmail remembers your voice, sign-off name, offer positioning, target ICP, and rules across every chat, campaign variation, and reply draft.
              </p>
            </div>

            <form
              onSubmit={(e) => void handleAddMemory(e)}
              className="rounded-[10px] bg-[#17191d] border border-[#23262b] p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={newMemoryCategory}
                  onChange={(e) => setNewMemoryCategory(e.target.value as AiMemoryCategory)}
                  className="h-8 px-2.5 rounded-md bg-[#0b0c0e] border border-[#2c2f35] text-xs text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]/70 max-w-full"
                >
                  {(Object.keys(MEMORY_CATEGORY_LABELS) as AiMemoryCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {MEMORY_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-[#5b6068]">Add durable rule or context</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newMemoryFact}
                  onChange={(e) => setNewMemoryFact(e.target.value)}
                  placeholder="e.g. Always sign off as Sam · We sell B2B ops audits to dental groups"
                  className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#2c2f35] text-xs text-[#e8e9eb] placeholder-[#5b6068] focus:outline-none focus:border-[#c6f432]/70"
                />
                <button
                  type="submit"
                  disabled={!newMemoryFact.trim() || memoryBusy}
                  className="h-9 px-3 rounded-md bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold whitespace-nowrap shrink-0 hover:brightness-105 disabled:opacity-40"
                >
                  Save
                </button>
              </div>
            </form>

            {sortedMemories.length === 0 ? (
              <div className="my-auto text-center py-10 px-4 space-y-2">
                <p className="text-sm font-medium text-[#e8e9eb]">No workspace memories saved yet</p>
                <p className="text-xs text-[#8a8f98] leading-relaxed">
                  Tell Ask Dmail things like "Remember I sign off as Alex" or "Our core offer is $2k/mo outbound revops" and it will remember automatically.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {sortedMemories.map((mem) => (
                  <div
                    key={mem.id}
                    className={`rounded-[10px] border p-3 flex items-start gap-2.5 ${
                      mem.pinned
                        ? 'bg-[#17191d] border-[#c6f432]/35'
                        : 'bg-[#15171b] border-[#23262b]'
                    }`}
                  >
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="text-[11px] text-[#8a8f98]">
                        <span className="text-[#e8e9eb]/80 font-medium">
                          {MEMORY_CATEGORY_LABELS[mem.category] || 'Context'}
                        </span>
                        {' · '}
                        <span>{mem.source === 'manual' ? 'Added by you' : 'Learned in chat'}</span>
                        {' · '}
                        <span className="tabular-nums">{formatRelativeTime(mem.updatedAt || mem.createdAt)}</span>
                      </div>
                      <p className="text-xs text-[#e8e9eb] leading-relaxed break-words">{mem.fact}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void togglePinAiMemory(mem.id)}
                        title={mem.pinned ? 'Unpin memory' : 'Pin memory'}
                        className={`w-7 h-7 rounded-md grid place-items-center hover:bg-[#121316] ${
                          mem.pinned ? 'text-[#c6f432]' : 'text-[#5b6068] hover:text-[#e8e9eb]'
                        }`}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteAiMemory(mem.id)}
                        title="Forget memory"
                        className="w-7 h-7 rounded-md grid place-items-center text-[#5b6068] hover:text-[#f16b6b] hover:bg-[#121316]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="pt-2 flex justify-end">
                  {!confirmClearMemories ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearMemories(true)}
                      className="text-xs text-[#5b6068] hover:text-[#f16b6b]"
                    >
                      Clear all memories
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-[#8a8f98]">Forget all {sortedMemories.length} memories?</span>
                      <button
                        type="button"
                        onClick={() => setConfirmClearMemories(false)}
                        className="px-2 py-1 rounded bg-[#17191d] text-[#8a8f98] hover:text-[#e8e9eb]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmClearMemories(false);
                          void clearAiMemories();
                        }}
                        className="px-2 py-1 rounded bg-[#f16b6b]/20 text-[#f16b6b] hover:bg-[#f16b6b]/30 font-medium"
                      >
                        Confirm clear
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* PANEL 3: ACTIVE CHAT */}
        {panelMode === 'chat' && (
          <>
            <div ref={scrollRef} className="flex-1 overflow-y-auto scroll-dark px-4 py-5 flex flex-col gap-5">
              {chatMessages.length === 0 ? (
                <div className="my-auto text-center space-y-2.5 px-6">
                  <p className="text-sm font-medium text-[#e8e9eb]">What are we working on?</p>
                  <p className="text-xs text-[#8a8f98] leading-relaxed">
                    Ask about replies, draft human outreach, find leads, or tell me your offer and tone preferences so I remember them across every session.
                  </p>
                  {aiMemories.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPanelMode('memory')}
                      className="inline-flex items-center gap-1.5 text-xs text-[#c6f432] hover:underline pt-1"
                    >
                      <Brain className="w-3.5 h-3.5" />
                      <span>{aiMemories.length} workspace {aiMemories.length === 1 ? 'memory' : 'memories'} active</span>
                    </button>
                  )}
                </div>
              ) : (
                chatMessages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div
                        key={msg.id}
                        className="self-end max-w-[85%] rounded-xl rounded-br-sm bg-[#17191d] border border-[#23262b] hl px-3.5 py-2.5 text-[#e8e9eb] space-y-2"
                      >
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {msg.attachments.map((att, idx) => (
                              <div
                                key={`${att.name}_${idx}`}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#121316] border border-[#2c2f35] text-[11px] text-[#c6f432]"
                              >
                                <FileText className="w-3 h-3 shrink-0" />
                                <span className="truncate max-w-[200px]">{att.name}</span>
                                {att.itemsCount ? (
                                  <span className="mono text-[#8a8f98]">({att.itemsCount})</span>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                      </div>
                    );
                  }

                  return (
                    <div key={msg.id} className="flex gap-3">
                      <div className="w-5 h-5 mt-0.5 shrink-0 rounded bg-[#c6f432]/12 text-[#c6f432] grid place-items-center font-bold text-[10px]">
                        D
                      </div>
                      <div className="flex-1 flex flex-col gap-2.5 min-w-0">
                        <p className="leading-[1.6] text-[#e8e9eb]/92 whitespace-pre-wrap break-words">
                          {msg.content}
                        </p>

                        {msg.memoriesSaved && msg.memoriesSaved.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setPanelMode('memory')}
                            className="text-left rounded-[10px] bg-[#15171b] border border-[#23262b] hover:border-[#c6f432]/40 px-3 py-2 flex items-start gap-2 transition-colors"
                          >
                            <Brain className="w-3.5 h-3.5 text-[#c6f432] mt-0.5 shrink-0" />
                            <div className="min-w-0 text-xs">
                              <span className="text-[#8a8f98]">Saved to memory · </span>
                              <span className="text-[#e8e9eb]">
                                {msg.memoriesSaved.map((m) => m.fact).join(' · ')}
                              </span>
                            </div>
                          </button>
                        )}

                        {msg.actionsExecuted?.map((act, i) => {
                          const actId = act.id || `${msg.id}_act_${i}`;
                          return (
                            <div
                              key={actId}
                              className="min-h-10 px-3 py-2 rounded-[10px] bg-[#17191d] border border-[#23262b] hl flex items-center gap-2.5"
                            >
                              <span
                                className={`w-4 h-4 rounded-full grid place-items-center shrink-0 ${
                                  act.success
                                    ? 'bg-[#c6f432]/15 text-[#c6f432]'
                                    : 'bg-[#f16b6b]/15 text-[#f16b6b]'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5" />
                              </span>
                              <span className={`flex-1 text-xs ${act.undone ? 'line-through text-[#5b6068]' : 'text-[#e8e9eb]'}`}>
                                {act.summary}
                              </span>
                              {act.reversible && !act.undone && act.id && (
                                <button
                                  type="button"
                                  onClick={() => void undoChatAction(msg.id, act.id!)}
                                  className="h-7 px-2.5 rounded-md text-[#8a8f98] hover:text-[#e8e9eb] hover:bg-[#121316] text-xs inline-flex items-center gap-1"
                                >
                                  <RotateCcw className="w-3 h-3" /> Undo
                                </button>
                              )}
                            </div>
                          );
                        })}

                        {msg.pendingConfirmation && (
                          <div className="rounded-[10px] bg-[#17191d] border border-[#23262b] hl p-3 space-y-2.5">
                            <div className="flex items-start gap-2.5">
                              <span className="w-4 h-4 mt-0.5 rounded-full border border-[#f2b33d]/60 grid place-items-center shrink-0">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    msg.pendingConfirmation.status === 'pending'
                                      ? 'bg-[#f2b33d] pulse'
                                      : msg.pendingConfirmation.status === 'confirmed'
                                        ? 'bg-[#c6f432]'
                                        : 'bg-[#5b6068]'
                                  }`}
                                />
                              </span>
                              <div className="flex-1 min-w-0">
                                <div className="font-medium text-[#e8e9eb]">
                                  {msg.pendingConfirmation.title}
                                </div>
                                <p className="text-xs text-[#8a8f98] mt-0.5 break-words">
                                  {msg.pendingConfirmation.detail}
                                </p>
                              </div>
                            </div>

                            {msg.pendingConfirmation.actionType === 'queue_custom_emails' &&
                              Array.isArray(msg.pendingConfirmation.params?.items) &&
                              msg.pendingConfirmation.params.items.length > 0 && (() => {
                                const items = msg.pendingConfirmation.params.items as CustomEmailItem[];
                                const showAll = Boolean(expandedPreviewIds[msg.id]);
                                const visible = showAll ? items : items.slice(0, 3);
                                return (
                                  <div className="space-y-1.5 pl-0 sm:pl-[26px]">
                                    <div className="max-h-52 overflow-y-auto scroll-dark space-y-1.5 pr-1">
                                      {visible.map((item, idx) => (
                                        <div
                                          key={`${item.email}_${idx}`}
                                          className="rounded-md bg-[#121316] border border-[#23262b] p-2 text-[11px] space-y-0.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="mono text-[#c6f432] truncate">{item.email}</span>
                                            {item.company && (
                                              <span className="text-[#5b6068] truncate">{item.company}</span>
                                            )}
                                          </div>
                                          <div className="font-medium text-[#e8e9eb] truncate">
                                            {item.subject}
                                          </div>
                                          <p className="text-[#8a8f98] line-clamp-2 whitespace-pre-wrap break-words">
                                            {item.body}
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                    {items.length > 3 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedPreviewIds((prev) => ({
                                            ...prev,
                                            [msg.id]: !showAll,
                                          }))
                                        }
                                        className="text-[11px] text-[#c6f432] hover:underline"
                                      >
                                        {showAll ? 'Show fewer' : `Show all ${items.length} recipients`}
                                      </button>
                                    )}
                                  </div>
                                );
                              })()}

                            {msg.pendingConfirmation.status === 'pending' ? (
                              <div className="flex flex-wrap gap-2 pl-0 sm:pl-[26px]">
                                <button
                                  type="button"
                                  disabled={confirmingMsgId === msg.id}
                                  onClick={() => cancelPendingAction(msg.id)}
                                  className="h-8 px-3 rounded-md bg-[#121316] border border-[#23262b] text-[#8a8f98] hover:text-[#e8e9eb] text-xs font-medium disabled:opacity-40"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={confirmingMsgId === msg.id}
                                  onClick={() => {
                                    if (confirmingMsgId === msg.id) return;
                                    setConfirmingMsgId(msg.id);
                                    void confirmPendingAction(msg.id).finally(() => {
                                      setConfirmingMsgId((prev) => (prev === msg.id ? null : prev));
                                    });
                                  }}
                                  className="h-8 px-3 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold text-xs inline-flex items-center gap-1.5 whitespace-nowrap hover:brightness-105 disabled:opacity-50"
                                >
                                  {confirmingMsgId === msg.id ? 'Running…' : (
                                    <>
                                      Confirm &amp; send <span className="hidden sm:inline mono text-[10px] opacity-60">⌘↵</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            ) : (
                              <div className="pl-0 sm:pl-[26px] text-[11px] text-[#5b6068]">
                                {msg.pendingConfirmation.status === 'confirmed' ? 'Confirmed and executed.' : 'Cancelled.'}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {chatBusy && (
                <div className="flex gap-3">
                  <div className="w-5 h-5 rounded bg-[#c6f432]/12 text-[#c6f432] grid place-items-center font-bold text-[10px]">
                    D
                  </div>
                  <span className="text-xs text-[#8a8f98] animate-pulse">Thinking…</span>
                </div>
              )}
            </div>

            <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2.5 flex flex-col gap-2.5 border-t border-[#23262b] shrink-0">
              <div className="flex sm:flex-wrap gap-1.5 overflow-x-auto scroll-dark pb-0.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => {
                      if (q.startsWith('Remember how I like')) {
                        setInput('Remember I write casually in 3 short sentences and sign off as ');
                        inputRef.current?.focus();
                      } else {
                        void sendChatCommand(q, VIEW_LABELS[activeNav]);
                      }
                    }}
                    disabled={chatBusy}
                    className="h-7 px-2.5 rounded-md border border-[#23262b] bg-[#15171b] text-[#8a8f98] text-xs whitespace-nowrap shrink-0 hover:text-[#e8e9eb] hover:bg-[#17191d] disabled:opacity-40"
                  >
                    {q}
                  </button>
                ))}
              </div>

              {fileError && (
                <div className="rounded-md bg-[#f16b6b]/12 border border-[#f16b6b]/35 px-3 py-1.5 text-[11px] text-[#f16b6b] flex items-center justify-between gap-2">
                  <span className="truncate">{fileError}</span>
                  <button type="button" onClick={() => setFileError(null)} className="shrink-0">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              {attachedBatch && (
                <div className="rounded-lg bg-[#17191d] border border-[#2c2f35] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-[#c6f432] shrink-0" />
                    <span className="font-medium text-[#e8e9eb] truncate">{attachedBatch.fileName}</span>
                    <span className="mono text-[11px] text-[#c6f432] shrink-0">
                      {attachedBatch.items.length > 0
                        ? `${attachedBatch.items.length} personalized emails ready`
                        : attachedBatch.contactsCount
                          ? `${attachedBatch.contactsCount} contacts`
                          : 'Document attached'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachedBatch(null)}
                    className="p-1 text-[#8a8f98] hover:text-[#e8e9eb] shrink-0"
                    title="Remove file"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="min-h-12 rounded-[10px] bg-[#0b0c0e] border border-[#2c2f35] focus-within:border-[#c6f432]/70 hl flex items-end gap-2 px-2.5 py-2"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx,.txt,.md,.json"
                  onChange={(e) => void handleAttachFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={chatBusy || parsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach .csv, .xlsx, .json, or .txt personalized messages"
                  className="w-8 h-8 rounded-md grid place-items-center text-[#8a8f98] hover:text-[#c6f432] hover:bg-[#17191d] shrink-0 disabled:opacity-40"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitMessage();
                    }
                  }}
                  placeholder="Ask Dmail, upload CSV/XLSX, or paste personalized emails (Shift+Enter for new line)…"
                  className="flex-1 min-w-0 bg-transparent text-[#e8e9eb] placeholder-[#5b6068] text-[13px] focus:outline-none resize-none leading-relaxed py-1.5 max-h-[180px] overflow-y-auto scroll-dark"
                />
                <button
                  type="submit"
                  disabled={(!input.trim() && !attachedBatch) || chatBusy || parsingFile}
                  className="kbd hover:text-[#e8e9eb] disabled:opacity-40 shrink-0 mb-1"
                  aria-label="Send command"
                >
                  <CornerDownLeft className="w-3 h-3" />
                </button>
              </form>
            </div>
          </>
        )}
      </aside>
    </div>
  );
};
