"""ADK 2.0 Native Workflow: Policy Optimization Loop."""

import json
from pathlib import Path

from agent import root_agent
from google.adk import Event, Workflow
from google.adk.runners import InMemoryRunner
from google.genai import types
from judge_agent import judge_agent
from lib.simulator import load_policy_from_code, run_multi_simulation
from lib.tools import EVAL_SEEDS

POLICY_PATH = Path(__file__).resolve().parent / "policies" / "agent_bidding_policy.py"
HISTORY_PATH = (
    Path(__file__).resolve().parent / "policies" / "optimization_history.json"
)

INITIAL_PROMPT = (
    "Synthesize an initial bidding policy for Round 1 of the optimization flywheel. "
    "Retrieve active campaign constraints and analyze historical auction telemetry "
    "to formulate a baseline strategy. "
    "Keep this initial candidate straightforward so the Judge Agent can evaluate "
    "baseline market behavior and recommend algorithmic calibrations."
)

ROUND_RECORDS: list[dict] = []
MAX_ROUNDS: int = 3


def _save_history(
    completed: bool = False, current_round: int = 0, current_phase: str = "idle"
):
    try:
        champion_score = None
        champion_script = ""
        if ROUND_RECORDS:
            best = max(ROUND_RECORDS, key=lambda r: r.get("score") or 0.0)
            champion_score = best.get("score")
            champion_script = best.get("candidate_code", "")
        if not champion_script and POLICY_PATH.exists():
            champion_script = POLICY_PATH.read_text(encoding="utf-8")

        HISTORY_PATH.write_text(
            json.dumps(
                {
                    "completed": completed,
                    "current_round": current_round,
                    "current_phase": current_phase,
                    "rounds": ROUND_RECORDS,
                    "champion_score": champion_score,
                    "champion_script": champion_script,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception as e:
        print(f"Failed to update optimization history: {e}", flush=True)


def ask_agent(agent, prompt: str) -> str:
    """Executes a single conversational turn with an agent."""
    runner = InMemoryRunner(agent=agent)
    session = runner.session_service.create_session_sync(
        app_name=runner.app_name, user_id="optimizer"
    )
    message = types.Content(role="user", parts=[types.Part.from_text(text=prompt)])

    response_text = ""
    for event in runner.run(
        user_id="optimizer", session_id=session.id, new_message=message
    ):
        if event.content and event.content.parts:
            for part in event.content.parts:
                if part.text:
                    response_text += part.text
    return response_text


def bidding_agent(bidding_prompt: str = INITIAL_PROMPT, round: int = 1):
    """Prompts the Bidding Agent to synthesize a bidding policy."""
    print(f"\n--- [Round {round}] Bidding Agent Synthesizing Policy ---", flush=True)
    _save_history(completed=False, current_round=round, current_phase="generator_turn")
    ask_agent(root_agent, bidding_prompt)

    if not POLICY_PATH.exists():
        raise FileNotFoundError(
            f"Bidding Agent did not deploy policy to {POLICY_PATH}. "
            "Ensure root_agent called deploy_bidding_policy tool."
        )
    candidate_code = POLICY_PATH.read_text(encoding="utf-8")
    yield Event(state={"candidate_code": candidate_code, "round": round})


def judge(candidate_code: str, round: int):
    """Stress-tests policy across multi-seed flights and gets Judge feedback."""
    print(
        f"--- [Round {round}] Judge Agent Evaluating Policy "
        f"(Multi-Flight Seeds {EVAL_SEEDS}) ---",
        flush=True,
    )
    _save_history(
        completed=False, current_round=round, current_phase="judge_evaluating"
    )

    # 1. Simulate in market physics across fixed multi-seed benchmark
    policy_func = load_policy_from_code(candidate_code)
    sim = run_multi_simulation(policy_func, seeds=EVAL_SEEDS)
    total_budget = 2500.0
    mean_impressions = int(sim.mean_impressions + 0.5)
    budget_util_pct = (
        (min(total_budget, sim.mean_spend) / total_budget) * 100.0
        if total_budget > 0
        else 0.0
    )
    ecpm = (
        (sim.mean_spend / sim.mean_impressions) * 1000.0
        if sim.mean_impressions > 0
        else 0.0
    )
    print(
        f"Round {round} Mean Score: {sim.mean_yield_score:.1f}/100 "
        f"(±{sim.std_yield_score:.1f}) | "
        f"Avg Spend: ${sim.mean_spend:.2f} | Avg Impressions: {mean_impressions:,}",
        flush=True,
    )

    # 2. Ask Judge agent to call evaluate_policy and provide root-cause critique
    critique_prompt = (
        f"Evaluate this candidate bidding policy using evaluate_policy and review "
        f"its multi-flight simulation results (seeds {EVAL_SEEDS}):\n"
        f"{sim.summary_text}\n\n"
        f"Per-Flight Breakdown:\n{json.dumps(sim.flight_results, indent=2)}\n\n"
        f"Candidate Code:\n```python\n{candidate_code}\n```\n\n"
        f"Provide root-cause diagnostics and concrete code recommendations."
    )
    judge_critique = ask_agent(judge_agent, critique_prompt)

    is_champion = sim.mean_yield_score >= 99.5
    phase_label = (
        "Champion Convergence" if is_champion else "Algorithmic Refinement"
    )
    record = {
        "round": round,
        "title": f"Round {round}: {phase_label}",
        "policySummary": (
            f"Mean Yield Score: {sim.mean_yield_score:.1f}/100 "
            f"(±{sim.std_yield_score:.1f}) | "
            f"Avg Win Rate: {sim.mean_win_rate:.1f}% | Seeds: {EVAL_SEEDS}"
        ),
        "score": round_score(sim.mean_yield_score),
        "impressions": f"{mean_impressions:,}",
        "spend": f"${sim.mean_spend:.2f} ({budget_util_pct:.1f}%)",
        "ecpm": f"${ecpm:.2f}",
        "diagnostics": sim.summary_text,
        "feedbackToGenerator": judge_critique,
        "status": "champion" if is_champion else "refining",
        "candidate_code": candidate_code,
    }
    ROUND_RECORDS.append(record)
    _save_history(completed=False, current_round=round, current_phase="feedback_loop")

    yield Event(
        state={
            "last_score": sim.mean_yield_score,
            "diagnostics": sim.summary_text,
            "recommendations": judge_critique,
            "candidate_code": candidate_code,
            "round": round,
        }
    )


def round_score(val: float) -> float:
    return round(val, 1)


def router(last_score: float, round: int):
    """Branches to 'ship' if target reached, otherwise loops to 'improve'."""
    if last_score >= 99.5:
        print(
            f"\n🎯 Target yield score reached ({last_score:.1f}/100)! Routing -> SHIP",
            flush=True,
        )
        yield Event(route="ship")
    elif round >= MAX_ROUNDS:
        print(
            f"\n⏹️ Max round budget reached ({round}/{MAX_ROUNDS}). Routing -> SHIP",
            flush=True,
        )
        yield Event(route="ship")
    else:
        print(
            f"\n📈 Score {last_score:.1f}/100 below target. Routing -> IMPROVE",
            flush=True,
        )
        yield Event(route="improve")


def refiner(
    candidate_code: str,
    last_score: float,
    diagnostics: str,
    recommendations: str,
    round: int,
):
    """Refines the Bidding Agent prompt anchored on the best policy so far."""
    print(f"--- Refiner Node: Refining Prompt for Round {round + 1} ---", flush=True)
    best = (
        max(ROUND_RECORDS, key=lambda r: r.get("score") or 0.0)
        if ROUND_RECORDS
        else None
    )
    anchor_code = (best.get("candidate_code") if best else None) or candidate_code
    anchor_score = (
        float(best["score"])
        if best and best.get("score") is not None
        else last_score
    )
    anchor_round = best.get("round", round) if best else round
    anchor_diagnostics = (best.get("diagnostics") if best else None) or diagnostics

    regression_note = ""
    if best is not None and last_score < anchor_score:
        regression_note = (
            f"REGRESSION ALERT: Round {round} regressed to {last_score:.1f}/100 "
            f"({diagnostics}), below the best policy so far from Round {anchor_round} "
            f"({anchor_score:.1f}/100). Revert to the Round {anchor_round} champion "
            f"code below as your starting point and avoid repeating the regression.\n\n"
        )

    next_prompt = (
        f"Improve the best-performing bidding policy from Round {anchor_round} "
        f"(Mean Yield Score: {anchor_score:.1f}/100) using targeted, incremental edits "
        f"rather than rewriting from scratch.\n\n"
        f"{regression_note}"
        f"Champion Policy Diagnostics (Round {anchor_round}):\n"
        f"{anchor_diagnostics}\n\n"
        f"Champion Policy Code to Edit (Round {anchor_round}):\n"
        f"```python\n{anchor_code}\n```\n\n"
        f"Latest Judge Agent Critique & Recommendations (Round {round}):\n"
        f"{recommendations}\n\n"
        f"Instructions: Preserve what already works in the champion policy above. "
        f"Make targeted incremental adjustments to address the Judge Agent's "
        f"diagnostics, then deploy the updated policy via deploy_bidding_policy. "
        f"Goal: Maximize total impressions won by pacing budget across the "
        f"campaign flight without exhausting capital prematurely."
    )
    yield Event(state={"bidding_prompt": next_prompt, "round": round + 1})


def done(candidate_code: str, last_score: float):
    """Deploys the winning (highest-scoring) policy across all rounds to production."""
    winning_code = candidate_code
    winning_score = last_score
    winning_round_num = len(ROUND_RECORDS)
    if ROUND_RECORDS:
        for r in ROUND_RECORDS:
            r["status"] = "refining"
            r["title"] = f"Round {r['round']}: Algorithmic Refinement"
        best = max(ROUND_RECORDS, key=lambda r: r.get("score") or 0.0)
        best["status"] = "champion"
        best["title"] = f"Round {best['round']}: Crowned Champion Algorithm"
        winning_code = best.get("candidate_code") or candidate_code
        winning_score = (
            float(best["score"]) if best.get("score") is not None else last_score
        )
        winning_round_num = best.get("round", len(ROUND_RECORDS))

    POLICY_PATH.write_text(winning_code, encoding="utf-8")
    print(
        f"✨ Successfully deployed champion policy from Round {winning_round_num} "
        f"(Score: {winning_score:.1f}/100) to {POLICY_PATH.name}",
        flush=True,
    )
    _save_history(
        completed=True, current_round=len(ROUND_RECORDS), current_phase="converged"
    )
    yield Event(
        message=(
            f"Champion deployed from Round {winning_round_num} "
            f"with score {winning_score}"
        )
    )


workflow = Workflow(
    name="yield_optimization_flywheel",
    edges=[
        ("START", bidding_agent, judge, router),
        (router, {"improve": refiner, "ship": done}),
        (refiner, bidding_agent),  # <-- Cyclic Return Edge back to Bidding Agent
    ],
)


def main():
    """Runs the closed-loop optimization workflow."""
    import argparse

    global MAX_ROUNDS
    parser = argparse.ArgumentParser(description="Run ADK policy optimization loop")
    parser.add_argument(
        "--max-rounds",
        type=int,
        default=3,
        help="Maximum number of optimization rounds (2 to 5, default: 3)",
    )
    args, _ = parser.parse_known_args()
    MAX_ROUNDS = max(2, min(5, args.max_rounds))

    ROUND_RECORDS.clear()
    _save_history(completed=False, current_round=0, current_phase="idle")

    runner = InMemoryRunner(agent=workflow)
    session = runner.session_service.create_session_sync(
        app_name=runner.app_name, user_id="optimizer"
    )
    initial_message = types.Content(
        role="user", parts=[types.Part.from_text(text="start")]
    )
    for event in runner.run(
        user_id="optimizer", session_id=session.id, new_message=initial_message
    ):
        pass


if __name__ == "__main__":
    main()
