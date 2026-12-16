import { useState, useEffect, useRef } from 'react';
import { 
  CheckCircle2,
  ArrowRight, ArrowDown, Play, RefreshCw, Award, Code2,
  Loader2, Terminal, Copy, Check, Lock,
  Sparkles, Workflow, Lightbulb
} from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { localizedDiagramSrc } from '../i18n';
import PythonCodeHighlight from './PythonCodeHighlight';
import Simulator from './Simulator';

interface RoundRecord {
  round: number;
  title: string;
  policySummary: string;
  score: number;
  impressions: string;
  spend: string;
  ecpm: string;
  diagnostics: string;
  feedbackToGenerator: string;
  status: 'refining' | 'champion';
  candidate_code?: string;
}

const INITIAL_WORKFLOW_CODE = `"""ADK 2.0 Native Workflow: Policy Optimization Loop."""

from google.adk import Workflow

from agent import root_agent
from judge_agent import judge_agent
from lib.nodes import bidding_agent, judge, router, refiner, done

workflow = Workflow(
    name="yield_optimization_flywheel",
    edges=[],
)`;

const FULLY_WIRED_WORKFLOW_CODE = `"""ADK 2.0 Native Workflow: Policy Optimization Loop."""

from google.adk import Workflow

from agent import root_agent
from judge_agent import judge_agent
from lib.nodes import bidding_agent, judge, router, refiner, done

workflow = Workflow(
    name="yield_optimization_flywheel",
    edges=[
        ("START", bidding_agent, judge, router),
        (router, {"improve": refiner, "ship": done}),
        (refiner, bidding_agent),
    ],
)`;

type StepId = 'initial_sequence' | 'conditional_branching' | 'cyclic_return';

interface StepTabItem {
  id: StepId;
  stepNum: number;
}

const STEP_TABS: StepTabItem[] = [
  {
    id: 'initial_sequence',
    stepNum: 1,
  },
  {
    id: 'conditional_branching',
    stepNum: 2,
  },
  {
    id: 'cyclic_return',
    stepNum: 3,
  },
];

const STEP_HINTS: Record<StepId, { code: string }> = {
  initial_sequence: {
    code: '("START", bidding_agent, judge, router),',
  },
  conditional_branching: {
    code: '(router, {"improve": refiner, "ship": done}),',
  },
  cyclic_return: {
    code: '(refiner, bidding_agent),',
  },
};

interface CodeExplanation {
  title: string;
  description: string;
}

interface StepDetails {
  codeSnippet: string;
  edgeLabel: string;
}

const STEP_DETAILS: Record<StepId, StepDetails> = {
  initial_sequence: {
    edgeLabel: '("START", bidding_agent, judge, router)',
    codeSnippet: `# Pipeline Node Definitions:
def bidding_agent(bidding_prompt: str = INITIAL_PROMPT, round: int = 1):
    """Prompts the Bidding Agent to synthesize a bidding policy."""
    ask_agent(root_agent, bidding_prompt)
    candidate_code = POLICY_PATH.read_text(encoding="utf-8")
    yield Event(state={"candidate_code": candidate_code, "round": round})


def judge(candidate_code: str, round: int):
    """Stress-tests policy in 600,000 auctions and obtains Judge Agent feedback."""
    policy_func = load_policy_from_code(candidate_code)
    sim = run_simulation(policy_func, seed=42)

    critique_prompt = (
        f"Review the simulation results for this candidate bidding policy:\\n"
        f"{sim.summary_text}\\n\\n"
        f"Candidate Code:\\n{candidate_code}\\n\\n"
        f"Provide root-cause diagnostics and concrete code recommendations."
    )
    judge_critique = ask_agent(judge_agent, critique_prompt)

    yield Event(
        state={
            "last_score": sim.yield_score,
            "diagnostics": sim.summary_text,
            "recommendations": judge_critique,
            "candidate_code": candidate_code,
            "round": round,
        }
    )


# 1. Linear Pipeline Sequence
# In ADK, passing a tuple ("START", node1, node2, ...) chains execution sequentially:
edges = [
    ("START", bidding_agent, judge, router),
]`,
  },
  conditional_branching: {
    edgeLabel: '(router, {"improve": refiner, "ship": done})',
    codeSnippet: `# Dynamic Routing Logic inside router node:
def router(last_score: float, round: int):
    if last_score >= 99.5:
        yield Event(route="ship")      # Target yield reached -> ship to production
    elif round >= MAX_ROUNDS:
        yield Event(route="ship")      # Round budget reached -> ship champion
    else:
        yield Event(route="improve")   # Below target -> route to refiner


# 2. Conditional Routing Dictionary
# Map router node outputs to destination nodes using a branch mapping dictionary:
edges = [
    ("START", bidding_agent, judge, router),
    (router, {"improve": refiner, "ship": done}),
]`,
  },
  cyclic_return: {
    edgeLabel: '(refiner, bidding_agent)',
    codeSnippet: `# In the refiner node, Judge Agent feedback is injected into the next round prompt:
def refiner(recommendations: str, round: int):
    next_prompt = (
        f"Synthesize an improved bidding policy for the campaign.\\n\\n"
        f"Previous Judge Agent Critique & Recommendations:\\n{recommendations}\\n\\n"
        f"Goal: Maximize total impressions won by pacing budget across the campaign flight."
    )
    yield Event(state={"bidding_prompt": next_prompt, "round": round + 1})


# 3. Cyclic Return Loop
# Connect the refiner node back to the bidding_agent node, creating an autonomous cycle:
edges = [
    ("START", bidding_agent, judge, router),
    (router, {"improve": refiner, "ship": done}),
    (refiner, bidding_agent),  # <-- Cyclic return edge back to Bidding Agent
]`,
  },
};

function stripComments(code: string): string {
  return code
    .split('\n')
    .map(line => {
      const idx = line.indexOf('#');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

function checkInitialSequenceWired(code: string): boolean {
  const uncommented = stripComments(code);
  const edgesMatch = uncommented.match(/edges\s*=\s*\[([\s\S]*?)\]/);
  const targetText = edgesMatch ? edgesMatch[1] : uncommented;
  return /\(\s*["']START["']\s*,\s*bidding_agent\s*,\s*judge\s*,\s*router\s*,?\s*\)/.test(targetText);
}

function checkConditionalBranchingWired(code: string): boolean {
  const uncommented = stripComments(code);
  const edgesMatch = uncommented.match(/edges\s*=\s*\[([\s\S]*?)\]/);
  const targetText = edgesMatch ? edgesMatch[1] : uncommented;

  const dictMatch = targetText.match(/router\s*,\s*\{([\s\S]*?)\}/);
  if (!dictMatch) return false;
  const dictContent = dictMatch[1];

  const hasImprove = /["']improve["']\s*:\s*refiner/.test(dictContent);
  const hasShip = /["']ship["']\s*:\s*done/.test(dictContent);
  return hasImprove && hasShip;
}

function checkCyclicReturnWired(code: string): boolean {
  const uncommented = stripComments(code);
  const edgesMatch = uncommented.match(/edges\s*=\s*\[([\s\S]*?)\]/);
  const targetText = edgesMatch ? edgesMatch[1] : uncommented;
  return /\(\s*refiner\s*,\s*bidding_agent\s*,?\s*\)/.test(targetText);
}

function loadStep7Checkpoint() {
  try {
    const raw = localStorage.getItem('vibetube_checkpoint_step7');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.workflowCode === 'string' &&
      /\b(simulation_judge|proposer)\b/.test(parsed.workflowCode)
    ) {
      return { ...parsed, workflowCode: INITIAL_WORKFLOW_CODE };
    }
    return parsed;
  } catch {
    return null;
  }
}

export default function OptimizationFlywheel({ navigate, activeLab }: { navigate: (v: string) => void; activeLab?: string }) {
  const { t, i18n } = useTranslation();
  const [checkpoint] = useState(() => loadStep7Checkpoint());
  const [workflowCode, setWorkflowCode] = useState<string>(checkpoint?.workflowCode || INITIAL_WORKFLOW_CODE);
  const [activeStepTab, setActiveStepTab] = useState<StepId>(checkpoint?.activeStepTab || 'initial_sequence');
  const [revealedHints, setRevealedHints] = useState<Record<string, boolean>>({});
  const [copiedHint, setCopiedHint] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        'vibetube_checkpoint_step7',
        JSON.stringify({ workflowCode, activeStepTab })
      );
    } catch {}
  }, [workflowCode, activeStepTab]);

  // Execution states
  const [isRunning, setIsRunning] = useState(false);
  const [loopCompleted, setLoopCompleted] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'generator_turn' | 'passing_to_judge' | 'judge_evaluating' | 'feedback_loop' | 'converged'>('idle');
  const [currentRound, setCurrentRound] = useState<number>(0);
  const [completedRounds, setCompletedRounds] = useState<RoundRecord[]>([]);
  const [championScript, setChampionScript] = useState<string>('');
  const [isSyncingDisk, setIsSyncingDisk] = useState(false);
  const [championScore, setChampionScore] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [maxRounds, setMaxRounds] = useState<number>(3);

  const pollTimerRef = useRef<any>(null);
  const executionSectionRef = useRef<HTMLDivElement>(null);

  // Dynamic Theme Detection matching Steps 4 & 6
  const [isLight, setIsLight] = useState(() => {
    if (typeof document !== 'undefined') {
      return document.documentElement.classList.contains('light');
    }
    return false;
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const checkTheme = () => setIsLight(document.documentElement.classList.contains('light'));
    checkTheme();
    const observer = new MutationObserver(checkTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const codeTagClass = isLight
    ? 'bg-slate-200/80 text-slate-900 border border-slate-300/60'
    : 'bg-overlay text-fg border border-hairline';

  const isInitialSequenceWired = checkInitialSequenceWired(workflowCode);
  const isConditionalBranchingWired = checkConditionalBranchingWired(workflowCode);
  const isCyclicReturnWired = checkCyclicReturnWired(workflowCode);

  const isWorkflowWired = isInitialSequenceWired && isConditionalBranchingWired && isCyclicReturnWired;
  const wiredCount = (isInitialSequenceWired ? 1 : 0) + (isConditionalBranchingWired ? 1 : 0) + (isCyclicReturnWired ? 1 : 0);

  const isTabUnlocked = (tabId: StepId): boolean => {
    if (tabId === 'initial_sequence') return true;
    if (tabId === 'conditional_branching') return isInitialSequenceWired;
    if (tabId === 'cyclic_return') return isInitialSequenceWired && isConditionalBranchingWired;
    return false;
  };

  const toggleHint = (stepId: string) => {
    setRevealedHints(prev => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  const handleCopyHint = (stepId: StepId) => {
    const codeToCopy = STEP_HINTS[stepId].code;
    navigator.clipboard.writeText(codeToCopy);
    setCopiedHint(stepId);
    setTimeout(() => setCopiedHint(null), 2000);
  };

  const handleInsertEdge = (stepId: StepId) => {
    setWorkflowCode(prev => {
      if (stepId === 'initial_sequence' && checkInitialSequenceWired(prev)) return prev;
      if (stepId === 'conditional_branching' && checkConditionalBranchingWired(prev)) return prev;
      if (stepId === 'cyclic_return' && checkCyclicReturnWired(prev)) return prev;

      const snippet = STEP_HINTS[stepId].code;
      const edgesMatch = prev.match(/edges\s*=\s*\[([\s\S]*?)\]/);
      if (!edgesMatch) return prev;

      const inner = edgesMatch[1];
      const trimmed = inner.trim();
      const newInner = trimmed.length > 0
        ? `${inner.replace(/\s+$/, '')}\n        ${snippet}\n    `
        : `\n        ${snippet}\n    `;

      return prev.replace(/edges\s*=\s*\[([\s\S]*?)\]/, `edges=[${newInner}]`);
    });
  };

  const fetchLiveHistory = async () => {
    setIsSyncingDisk(true);
    try {
      const res = await fetch('/optimization/history');
      if (res.ok) {
        const data = await res.json();

        if (data.rounds && Array.isArray(data.rounds) && data.rounds.length > 0) {
          setCompletedRounds(data.rounds);
          // If rounds already exist, auto-wire edges in editor for convenience
          setWorkflowCode(FULLY_WIRED_WORKFLOW_CODE);
        }

        if (data.current_round !== undefined && data.current_round > 0) {
          setCurrentRound(data.current_round);
        }
        if (data.current_phase) {
          setPhase(data.current_phase);
        }
        if (data.completed) {
          setLoopCompleted(true);
          setPhase('converged');
          if (data.champion_score) {
            setChampionScore(data.champion_score);
          }
          const roundsToUse = (data.rounds && Array.isArray(data.rounds) && data.rounds.length > 0)
            ? data.rounds
            : [];
          if (roundsToUse.length > 0) {
            const winningRound =
              roundsToUse.find((r: RoundRecord) => r.status === 'champion') ||
              roundsToUse.reduce((best: RoundRecord, cur: RoundRecord) => (cur.score > best.score ? cur : best), roundsToUse[0]);
            const impNum = parseInt(String(winningRound.impressions).replace(/,/g, ''), 10) || 507989;
            const spendNum = parseFloat(String(winningRound.spend).replace(/[^0-9.]/g, '')) || 2500.0;
            const ecpmNum = parseFloat(String(winningRound.ecpm).replace(/[^0-9.]/g, '')) || 4.92;
            const remainingNum = Math.max(0, 2500 - spendNum);
            try {
              localStorage.setItem('vibetube_flight_attempt_3', JSON.stringify({
                impressions: impNum,
                winRate: Math.round((impNum / 600000) * 1000) / 10,
                spend: spendNum,
                remaining: remainingNum,
                ecpm: ecpmNum,
                yieldScore: winningRound.score,
              }));
            } catch (e) {}
          }
        }
        if (data.champion_script && data.champion_script.trim().length > 0) {
          setChampionScript(data.champion_script);
          if (data.completed) {
            setLoopCompleted(true);
          }
        } else if (data.policy_exists === false && !data.completed) {
          setChampionScript('');
          setLoopCompleted(false);
        }
        return data;
      }
    } catch (err) {
      console.warn('Failed to fetch /optimization/history:', err);
    } finally {
      setIsSyncingDisk(false);
    }
    return null;
  };

  const fetchLiveHistoryRef = useRef(fetchLiveHistory);
  fetchLiveHistoryRef.current = fetchLiveHistory;

  useEffect(() => {
    void activeLab;
    fetchLiveHistoryRef.current();
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeLab]);

  const cliCommand = maxRounds === 3
    ? 'python agentic_data_engineer/optimize_loop.py'
    : `python agentic_data_engineer/optimize_loop.py --max-rounds ${maxRounds}`;

  const handleCopyCommand = () => {
    navigator.clipboard.writeText(cliCommand);
    setCopiedCommand(true);
    setTimeout(() => setCopiedCommand(false), 2000);
  };

  const handleRunFlywheel = async () => {
    if (isRunning) return;
    setErrorMessage(null);

    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    setIsRunning(true);
    setLoopCompleted(false);
    setCompletedRounds([]);
    setCurrentRound(1);
    setPhase('generator_turn');

    try {
      const res = await fetch('/optimization/run-loop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_rounds: maxRounds }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const detail = errText.trim() ? errText.trim() : t('optimizationFlywheel.errors.backendUnreachable');
        throw new Error(t('optimizationFlywheel.errors.launchFailedStatus', { status: res.status, detail }));
      }

      // Active live polling mode every 1.5s
      const pollInterval = setInterval(async () => {
        try {
          const data = await fetchLiveHistory();
          if (!data) return;

          if (data.rounds && Array.isArray(data.rounds) && data.rounds.length > 0) {
            setCompletedRounds(data.rounds);
          }
          if (data.current_round !== undefined && data.current_round > 0) {
            setCurrentRound(data.current_round);
          }
          if (data.current_phase) {
            setPhase(data.current_phase);
          }

          if (data.completed) {
            clearInterval(pollInterval);
            pollTimerRef.current = null;
            setIsRunning(false);
            setLoopCompleted(true);
            setPhase('converged');

            const roundsList = (data.rounds && Array.isArray(data.rounds) && data.rounds.length > 0)
              ? data.rounds
              : [];
            if (roundsList.length > 0) {
              const winningRound =
                roundsList.find((r: RoundRecord) => r.status === 'champion') ||
                roundsList.reduce((best: RoundRecord, cur: RoundRecord) => (cur.score > best.score ? cur : best), roundsList[0]);
              const winningCode = winningRound.candidate_code || data.champion_script || '';
              const finalScore = winningRound.score !== undefined ? winningRound.score : data.champion_score;

              if (finalScore !== undefined && finalScore !== null) {
                setChampionScore(finalScore);
              }
              if (winningCode) {
                setChampionScript(winningCode);
              }

              const impNum = parseInt(String(winningRound.impressions).replace(/,/g, ''), 10) || 507989;
              const spendNum = parseFloat(String(winningRound.spend).replace(/[^0-9.]/g, '')) || 2500.0;
              const ecpmNum = parseFloat(String(winningRound.ecpm).replace(/[^0-9.]/g, '')) || 4.92;
              const remainingNum = Math.max(0, 2500 - spendNum);
              try {
                localStorage.setItem('vibetube_flight_attempt_3', JSON.stringify({
                  impressions: impNum,
                  winRate: Math.round((impNum / 600000) * 1000) / 10,
                  spend: spendNum,
                  remaining: remainingNum,
                  ecpm: ecpmNum,
                  yieldScore: finalScore,
                }));
              } catch (e) {}

              if (winningCode) {
                try {
                  await fetch('/campaign/script?file=agent_bidding_policy.py', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ filename: 'agent_bidding_policy.py', script: winningCode }),
                  });
                } catch (err) {
                  console.warn('Failed to sync champion policy to disk:', err);
                }
              }
            }
          }
        } catch (pollErr) {
          console.warn('Error polling /optimization/history:', pollErr);
        }
      }, 1500);

      pollTimerRef.current = pollInterval;
    } catch (err: any) {
      console.error('Live execution of /optimization/run-loop failed:', err);
      setIsRunning(false);
      setErrorMessage(err.message || t('optimizationFlywheel.errors.launchFailed'));
    }
  };

  const nextTabId: StepId | null =
    activeStepTab === 'initial_sequence'
      ? 'conditional_branching'
      : activeStepTab === 'conditional_branching'
      ? 'cyclic_return'
      : null;
  const hasNextTab = nextTabId !== null;

  const isCurrentStepWired =
    activeStepTab === 'initial_sequence'
      ? isInitialSequenceWired
      : activeStepTab === 'conditional_branching'
      ? isConditionalBranchingWired
      : isCyclicReturnWired;

  const currentStepDetails = STEP_DETAILS[activeStepTab];
  const currentExplanations = t(`optimizationFlywheel.details.${activeStepTab}.explanations`, { returnObjects: true }) as CodeExplanation[];

  return (
    <div className="animate-rise pb-24 space-y-8 max-w-6xl mx-auto">
      {/* 1. ADK 2.0 Cyclic Workflow Diagram */}
      <div className="rounded-3xl overflow-hidden border border-hairline bg-[#FDFBF7] dark:bg-slate-950/40 p-6 md:p-8 shadow-xl flex flex-col items-center justify-center">
        <img
          src={localizedDiagramSrc('/adk_workflow_diagram.png', i18n.resolvedLanguage)}
          alt={t('optimizationFlywheel.diagramAlt')}
          className="w-full max-w-4xl max-h-[460px] object-contain mx-auto rounded-xl drop-shadow-md"
        />
        <p className="text-sm text-slate-600 dark:text-fg-muted font-sans mt-3 text-center max-w-2xl leading-relaxed">
          <Trans i18nKey="optimizationFlywheel.diagramCaption" components={{ strong: <strong /> }} />
        </p>
      </div>

      {/* 2. Interactive workflow.py Code Assembly (Editable, Single Instance Above Stepper) */}
      <div id="workflow-code-editor" className="rounded-3xl overflow-hidden border border-hairline bg-card shadow-xl">
        <PythonCodeHighlight
          code={workflowCode}
          filename="agentic_data_engineer/workflow.py"
          editable={true}
          showCopy={false}
          onChange={setWorkflowCode}
          onReset={() => {
            setWorkflowCode(INITIAL_WORKFLOW_CODE);
            setActiveStepTab('initial_sequence');
          }}
          isModified={workflowCode !== INITIAL_WORKFLOW_CODE}
          className="max-h-[640px]"
        />
      </div>

      {/* 3. Unified 3-Step Assembly Stepper (Workflow Edges) */}
      <div className="rounded-3xl border border-hairline bg-card shadow-xl overflow-hidden p-6 md:p-8 space-y-6">
        {/* Stepper Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-hairline pb-4 gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-600 dark:text-purple-400">
              <Workflow size={18} />
            </div>
            <div>
              <h3 className="text-base font-bold text-fg">
                {t('optimizationFlywheel.assemblyTitle')}
              </h3>
              <span className="text-sm text-fg-muted font-sans">
                {t('optimizationFlywheel.assemblySubtitle')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-mono px-3 py-1 rounded-xl bg-overlay border border-hairline text-fg-muted">
              {t('optimizationFlywheel.statusLabel')} <strong className={isWorkflowWired ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>{isWorkflowWired ? t('optimizationFlywheel.statusComplete') : t('optimizationFlywheel.statusWired', { count: wiredCount })}</strong>
            </span>
          </div>
        </div>

        {/* Stepper Tabs Bar with Sequential Step Locking */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {STEP_TABS.map((tab) => {
            const isSelected = activeStepTab === tab.id;
            const isDone = tab.id === 'initial_sequence'
              ? isInitialSequenceWired
              : tab.id === 'conditional_branching'
              ? isConditionalBranchingWired
              : isCyclicReturnWired;
            const unlocked = isTabUnlocked(tab.id);
            const tabLabel = t(`optimizationFlywheel.tabs.${tab.id}`);

            return (
              <button
                key={tab.id}
                type="button"
                disabled={!unlocked}
                onClick={() => unlocked && setActiveStepTab(tab.id)}
                className={`p-3.5 rounded-2xl border text-left transition-all relative flex items-center justify-between gap-2 ${
                  !unlocked
                    ? 'bg-overlay/20 border-hairline/60 opacity-40 cursor-not-allowed'
                    : isSelected
                    ? 'bg-card border-purple-500 shadow-md ring-2 ring-purple-500/20 cursor-pointer'
                    : isDone
                    ? 'bg-card/70 border-emerald-500/30 hover:border-emerald-500/60 cursor-pointer'
                    : 'bg-overlay/40 border-hairline hover:bg-overlay hover:border-slate-400/40 cursor-pointer'
                }`}
                title={!unlocked ? t('optimizationFlywheel.unlockTitle') : tabLabel}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                    !unlocked
                      ? 'bg-overlay text-fg-muted/60'
                      : isDone
                      ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                      : isSelected
                      ? 'bg-purple-500 text-white'
                      : 'bg-overlay text-fg-muted'
                  }`}>
                    {!unlocked ? (
                      <Lock size={12} />
                    ) : isDone ? (
                      <Check size={13} />
                    ) : (
                      <Workflow size={13} />
                    )}
                  </div>
                  <span className={`text-xs sm:text-sm font-bold font-mono truncate ${
                    !unlocked
                      ? 'text-fg-muted/60'
                      : isSelected
                      ? 'text-fg'
                      : isDone
                      ? 'text-fg'
                      : 'text-fg-muted'
                  }`}>
                    {tabLabel}
                  </span>
                </div>
                {isDone ? (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20">
                    {t('optimizationFlywheel.done')}
                  </span>
                ) : !unlocked ? (
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 bg-overlay text-fg-muted/60 border-hairline">
                    {t('optimizationFlywheel.locked')}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Tab Content for activeStepTab */}
        <div className="space-y-4 animate-rise">
          <PythonCodeHighlight
            code={currentStepDetails.codeSnippet}
            filename={t(`optimizationFlywheel.details.${activeStepTab}.filename`)}
            editable={false}
            showCopy={false}
            className="max-h-[500px]"
          />

          {/* Help cards grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 pt-2">
            {currentExplanations.map((item) => (
              <div key={item.title} className="p-4 bg-card rounded-2xl border border-hairline shadow-sm space-y-1.5">
                <h5 className="text-sm font-semibold text-fg flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-vibe-cyan shrink-0" />
                  {item.title}
                </h5>
                <p className="text-sm text-fg-muted leading-relaxed font-sans">{item.description}</p>
              </div>
            ))}
          </div>

          {/* Action Instruction & Next Navigation Bar */}
          <div className="pt-4 border-t border-hairline space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border ${
                  isCurrentStepWired
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                    : isLight
                    ? 'bg-slate-100 border-slate-200 text-slate-500'
                    : 'bg-overlay border-hairline text-fg-muted'
                }`}>
                  {isCurrentStepWired ? <Check size={16} /> : <Workflow size={16} />}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-fg font-sans">
                    {isCurrentStepWired ? (
                      <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 font-mono">
                        <Trans
                          i18nKey="optimizationFlywheel.edgeRegistered"
                          values={{ edge: currentStepDetails.edgeLabel }}
                          components={{ edge: <code className="font-bold" />, edges: <code className="font-bold" /> }}
                        />
                      </span>
                    ) : (
                      <span>
                        <Trans
                          i18nKey="optimizationFlywheel.edgeRegister"
                          values={{ edge: currentStepDetails.edgeLabel }}
                          components={{
                            edge: <code className={`font-mono text-xs px-1.5 py-0.5 rounded ${codeTagClass}`} />,
                            edges: <code className="font-mono text-fg font-bold" />,
                          }}
                        />
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {hasNextTab ? (
                <button
                  type="button"
                  disabled={!isCurrentStepWired}
                  onClick={() => isCurrentStepWired && setActiveStepTab(nextTabId)}
                  className={`px-5 py-2.5 rounded-xl font-mono text-xs font-bold transition-all flex items-center justify-center gap-2 shrink-0 ${
                    isCurrentStepWired
                      ? 'bg-vibe-cyan hover:bg-vibe-cyan/90 text-black shadow-md cursor-pointer hover:shadow-vibe-cyan/20'
                      : isLight
                      ? 'bg-slate-100 text-slate-400 border border-slate-200 opacity-60 cursor-not-allowed'
                      : 'bg-overlay text-fg-muted border border-hairline opacity-40 cursor-not-allowed'
                  }`}
                  title={isCurrentStepWired ? t('optimizationFlywheel.nextTitle') : t('optimizationFlywheel.nextLockedTitle')}
                >
                  <span>{t('optimizationFlywheel.next')}</span>
                </button>
              ) : isWorkflowWired ? (
                <button
                  type="button"
                  onClick={() => executionSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
                  className="px-4 py-2 bg-vibe-cyan hover:bg-vibe-cyan/90 text-black rounded-xl text-xs font-semibold font-mono flex items-center justify-center gap-1.5 transition-all shadow-sm shrink-0 cursor-pointer"
                >
                  <span>{t('optimizationFlywheel.runFlywheel')}</span>
                </button>
              ) : null}
            </div>

            {!isCurrentStepWired && (
              <div className={`p-2.5 sm:p-3 rounded-xl border font-mono text-sm flex items-center justify-between gap-3 ${
                isLight
                  ? 'bg-slate-50 border-slate-200 text-slate-900 shadow-xs'
                  : 'bg-overlay/60 border-hairline text-vibe-cyan shadow-inner'
              }`}>
                <code className="overflow-x-auto select-all py-0.5">{STEP_HINTS[activeStepTab].code}</code>
                <button
                  type="button"
                  onClick={() => handleCopyHint(activeStepTab)}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-medium transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    copiedHint === activeStepTab
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-semibold'
                      : isLight
                      ? 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
                      : 'bg-overlay hover:bg-hairline text-fg-muted hover:text-fg border-hairline'
                  }`}
                  title={t('optimizationFlywheel.copyTitle')}
                >
                  {copiedHint === activeStepTab ? (
                    <>
                      <Check size={13} className="text-emerald-500" />
                      <span>{t('optimizationFlywheel.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      <span>{t('optimizationFlywheel.copy')}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Reveal Hint Component */}
          {!isCurrentStepWired && (
            <div className={`rounded-2xl border p-4 space-y-3 transition-colors ${
              isLight
                ? 'bg-amber-50/70 border-amber-200/90 text-slate-900 shadow-xs'
                : 'bg-overlay/30 border-hairline text-fg'
            }`}>
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => toggleHint(activeStepTab)}
                  className="text-sm font-mono font-bold text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Lightbulb size={16} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>{revealedHints[activeStepTab] ? t('optimizationFlywheel.hideHint') : t('optimizationFlywheel.revealHint')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleInsertEdge(activeStepTab)}
                  className="text-xs font-mono font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer flex items-center gap-1"
                >
                  <span>{t('optimizationFlywheel.insertIntoWorkflow')}</span>
                  <ArrowRight size={12} />
                </button>
              </div>

              {revealedHints[activeStepTab] && (
                <div className={`pt-3 border-t space-y-2.5 animate-rise ${isLight ? 'border-amber-200/80' : 'border-hairline'}`}>
                  <p className={`text-sm font-sans leading-relaxed ${isLight ? 'text-slate-800 font-medium' : 'text-fg'}`}>
                    {t(`optimizationFlywheel.hints.${activeStepTab}`)}
                  </p>
                  <div className={`p-2.5 sm:p-3 rounded-xl border font-mono text-sm flex items-center justify-between gap-3 ${
                    isLight
                      ? 'bg-white border-slate-200 text-slate-900 shadow-xs'
                      : 'bg-slate-950 border-slate-800 text-amber-300 shadow-inner'
                  }`}>
                    <code className="overflow-x-auto select-all py-0.5">{STEP_HINTS[activeStepTab].code}</code>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleInsertEdge(activeStepTab)}
                        className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                          isLight
                            ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300'
                            : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border-amber-500/40'
                        }`}
                        title={t('optimizationFlywheel.insertTitle')}
                      >
                        <Sparkles size={12} />
                        <span>{t('optimizationFlywheel.insert')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyHint(activeStepTab)}
                        className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                          copiedHint === activeStepTab
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-semibold'
                            : isLight
                            ? 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                            : 'bg-overlay hover:bg-hairline text-fg-muted hover:text-fg border-hairline'
                        }`}
                        title={t('optimizationFlywheel.copyTitle')}
                      >
                        {copiedHint === activeStepTab ? (
                          <>
                            <Check size={13} className="text-emerald-500" />
                            <span>{t('optimizationFlywheel.copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy size={13} />
                            <span>{t('optimizationFlywheel.copy')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SECTION 2: LIVE OPTIMIZATION FLYWHEEL EXECUTION (Gated by edges wiring) */}
      {/* ========================================================================= */}
      <div ref={executionSectionRef}>
        {!isWorkflowWired ? (
          <div className="p-8 rounded-3xl border-2 border-dashed border-amber-500/40 bg-amber-500/5 text-center space-y-3 animate-rise">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-700 dark:text-amber-400 flex items-center justify-center mx-auto border border-amber-500/30">
              <Lock size={22} />
            </div>
            <h3 className="text-base font-bold text-fg">
              {t('optimizationFlywheel.lockedTitle')}
            </h3>
            <p className="text-sm text-fg-muted max-w-md mx-auto font-sans">
              {t('optimizationFlywheel.lockedBody')}
            </p>
          </div>
        ) : (
          <div className="space-y-6 animate-rise">
          {/* CLI Execution Command Box */}
          <div className="p-5 rounded-2xl border border-slate-300 dark:border-slate-700/60 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white font-mono text-xs shadow-xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-300 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Terminal size={15} className="text-cyan-700 dark:text-vibe-cyan" />
                <span className="font-bold text-slate-900 dark:text-slate-100">{t('optimizationFlywheel.cliTitle')}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyCommand}
                  className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white rounded-lg border border-slate-300 dark:border-slate-700 transition-all flex items-center gap-1.5 cursor-pointer text-xs font-semibold"
                >
                  {copiedCommand ? (
                    <>
                      <Check size={13} className="text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-700 dark:text-emerald-400 font-bold">{t('optimizationFlywheel.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      <span>{t('optimizationFlywheel.copyCommand')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="p-3 bg-white dark:bg-slate-950/90 rounded-xl border border-slate-300 dark:border-slate-800 text-cyan-950 dark:text-cyan-300 select-all overflow-x-auto font-mono text-xs font-bold leading-relaxed shadow-inner">
              {cliCommand}
            </div>

            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 font-sans">
              <span>{t('optimizationFlywheel.cliHint')}</span>
            </div>
          </div>

          {/* Live Execution Control Bar */}
          <div className="p-6 bg-card rounded-3xl border border-hairline shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-fg flex items-center gap-2">
                <RefreshCw size={18} className={isRunning ? 'animate-spin text-vibe-cyan' : 'text-vibe-cyan'} />
                <span>{t('optimizationFlywheel.flywheelTitle')}</span>
              </h3>
              <p className="text-sm text-fg-muted font-sans mt-0.5">
                {t('optimizationFlywheel.flywheelSubtitle', { maxRounds })}
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono font-semibold text-fg-muted">{t('optimizationFlywheel.roundsLabel')}</span>
                <div className="inline-flex items-stretch rounded-full overflow-hidden border border-slate-300 dark:border-slate-600 shadow-sm">
                  <button
                    type="button"
                    onClick={() => setMaxRounds(prev => Math.max(2, prev - 1))}
                    disabled={isRunning || maxRounds <= 2}
                    aria-label={t('optimizationFlywheel.decreaseRounds')}
                    className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-black font-mono font-bold text-sm transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none"
                  >
                    &minus;
                  </button>
                  <span className="px-3.5 py-1.5 bg-white text-black font-mono font-bold text-sm flex items-center justify-center border-x border-slate-300 select-none min-w-[2.25rem]">
                    {maxRounds}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMaxRounds(prev => Math.min(5, prev + 1))}
                    disabled={isRunning || maxRounds >= 5}
                    aria-label={t('optimizationFlywheel.increaseRounds')}
                    className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-black font-mono font-bold text-sm transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none"
                  >
                    +
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRunFlywheel}
                disabled={isRunning}
                className="px-6 py-2.5 bg-vibe-cyan hover:bg-vibe-cyan/90 text-black font-semibold text-sm rounded-xl transition-all shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isRunning ? (
                  <>
                    <RefreshCw size={14} className="animate-spin text-black" />
                    <span>{phase !== 'idle'
                      ? t('optimizationFlywheel.runningPhase', { round: currentRound, phase: t(`optimizationFlywheel.phases.${phase}`, { defaultValue: phase.replace(/_/g, ' ') }) })
                      : t('optimizationFlywheel.running', { round: currentRound })}</span>
                  </>
                ) : loopCompleted ? (
                  <>
                    <RefreshCw size={14} />
                    <span>{t('optimizationFlywheel.replay')}</span>
                  </>
                ) : (
                  <>
                    <Play size={14} className="fill-black" />
                    <span>{t('optimizationFlywheel.launch')}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-2xl text-xs text-red-700 dark:text-red-300 font-mono">
              {errorMessage}
            </div>
          )}

          {/* Rounds Telemetry Table */}
          <div className="space-y-4">
            {completedRounds.length === 0 ? (
              <div className="p-8 bg-card rounded-3xl border border-dashed border-hairline text-center space-y-2">
                {isRunning ? (
                  <div className="flex flex-col items-center justify-center space-y-3 py-4">
                    <Loader2 size={24} className="animate-spin text-vibe-cyan" />
                    <p className="text-sm font-sans text-fg">
                      {t('optimizationFlywheel.synthesizing')}
                    </p>
                    <span className="text-xs font-sans text-fg-muted">
                      {t('optimizationFlywheel.simulatingAuctions')}
                    </span>
                  </div>
                ) : (
                  <p className="text-sm font-sans text-fg-muted">
                    <Trans i18nKey="optimizationFlywheel.notRunYet" components={{ strong: <strong className="text-fg" /> }} />
                  </p>
                )}
              </div>
            ) : (
              <div className="p-6 bg-card rounded-3xl border border-hairline shadow-xl space-y-4 animate-rise">
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-xs">
                    <thead>
                      <tr className="border-b border-hairline text-fg-muted uppercase tracking-wider text-xs font-semibold">
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.iteration')}</th>
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.yieldScore')}</th>
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.impressions')}</th>
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.totalSpend')}</th>
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.ecpm')}</th>
                        <th className="py-3 px-3 font-medium">{t('optimizationFlywheel.table.strategyFocus')}</th>
                        <th className="py-3 px-3 font-medium text-right">{t('optimizationFlywheel.table.verdict')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {completedRounds.map((r) => (
                        <tr 
                          key={r.round} 
                          className={`transition-all animate-rise ${
                            r.status === 'champion'
                              ? 'text-fg bg-emerald-500/10 font-medium'
                              : 'text-fg-muted hover:text-fg hover:bg-overlay/40'
                          }`}
                        >
                          <td className="py-3 px-3 font-bold text-fg whitespace-nowrap">
                            <span className="flex items-center gap-2">
                              <span className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold ${
                                r.status === 'champion' 
                                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30' 
                                  : 'bg-vibe-cyan/15 text-cyan-800 dark:text-vibe-cyan border border-vibe-cyan/30'
                              }`}>
                                {r.round}
                              </span>
                              <span>{t('optimizationFlywheel.round', { round: r.round })}</span>
                            </span>
                          </td>
                          <td className={`py-3 px-3 font-bold ${
                            r.score >= 95 ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-400'
                          }`}>
                            {r.score} / 100
                          </td>
                          <td className="py-3 px-3 text-fg">{r.impressions}</td>
                          <td className="py-3 px-3">{r.spend}</td>
                          <td className="py-3 px-3">{r.ecpm}</td>
                          <td className="py-3 px-3 text-xs font-sans text-fg-muted">
                            {r.title.replace(/^Round \d+:\s*/, '')}
                          </td>
                          <td className="py-3 px-3 text-right whitespace-nowrap">
                            {r.status === 'champion' ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/40 text-xs font-semibold">
                                <Award size={12} />
                                <span>{t('optimizationFlywheel.crownedChampion')}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/15 text-amber-950 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30 text-xs font-semibold">
                                <RefreshCw size={11} />
                                <span>{t('optimizationFlywheel.iterating')}</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Champion Bidding Policy Viewer */}
          {loopCompleted && (() => {
            const championRound =
              completedRounds.find(r => r.status === 'champion') ||
              (completedRounds.length > 0
                ? completedRounds.reduce((best, cur) => (cur.score > best.score ? cur : best), completedRounds[0])
                : null);
            return (
            <div className="space-y-4 animate-rise pt-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-mono font-bold text-fg uppercase tracking-wider">
                  <Code2 size={15} className="text-emerald-600 dark:text-emerald-400" />
                  <span>{championRound ? t('optimizationFlywheel.championPolicyRound', { round: championRound.round }) : t('optimizationFlywheel.championPolicy')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-emerald-950 dark:text-emerald-300 font-bold bg-emerald-100 dark:bg-emerald-500/10 px-3 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-500/20">
                    {t('optimizationFlywheel.score', { score: championScore !== null ? championScore.toFixed(1) : (championRound ? championRound.score.toFixed(1) : '—') })}
                  </span>
                  <button
                    type="button"
                    onClick={fetchLiveHistory}
                    title={t('optimizationFlywheel.reloadTitle')}
                    className="p-1.5 rounded-lg bg-overlay hover:bg-card border border-hairline text-fg-muted hover:text-fg transition-all text-xs flex items-center gap-1 font-mono cursor-pointer"
                  >
                    <RefreshCw size={12} className={isSyncingDisk ? 'animate-spin text-emerald-400' : ''} />
                    <span className="text-xs font-semibold">{t('optimizationFlywheel.syncDisk')}</span>
                  </button>
                </div>
              </div>

              <div className="p-6 bg-card rounded-3xl border border-hairline shadow-2xl space-y-6">
                <div className="rounded-2xl overflow-hidden border border-hairline bg-card shadow-md">
                  <PythonCodeHighlight
                    code={championScript}
                    filename="agent_bidding_policy.py"
                    editable={false}
                    className="max-h-[480px]"
                  />
                </div>

                <div className="p-5 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-300 dark:border-emerald-500/30 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-4 animate-rise shadow-sm">
                  <div className="flex items-center gap-2.5 text-xs font-mono text-emerald-950 dark:text-emerald-300">
                    <CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <div>
                      <strong className="block text-fg font-sans">{t('optimizationFlywheel.deployedTitle')}</strong>
                      <span className="text-fg-muted text-xs font-sans">{t('optimizationFlywheel.deployedBody')}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById('champion-simulator');
                      el?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className="px-5 py-2.5 bg-card hover:bg-overlay text-fg font-semibold rounded-xl text-xs border border-hairline transition-all flex items-center gap-2 cursor-pointer shrink-0"
                  >
                    <span>{t('optimizationFlywheel.scrollToSimulation')}</span>
                    <ArrowDown size={14} />
                  </button>
                </div>
              </div>

              {/* Embedded Champion Simulation Runner (Attempt 3) */}
              <div id="champion-simulator" className="pt-2">
                <Simulator navigate={navigate} activeLab={activeLab} attempt={3} embedded={true} />
              </div>
            </div>
            );
          })()}
        </div>
      )}
      </div>
    </div>
  );
}
