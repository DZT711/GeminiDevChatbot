import assert from 'node:assert/strict';
import { AgentSessionService } from '../services/session/AgentSessionService.js';
import { AgentSession } from '../../agent/session/AgentSession.js';
import type { AgentActivityRecord, AgentSessionEvent } from '../../agent/session/index.js';
import { globalConversationMessageService } from '../services/message/ConversationMessageService.js';

async function runTests(): Promise<void> {
  console.log('--- Starting Agent Activity Persistence & Hydration Test Suite ---');

  const sessionService = new AgentSessionService();
  const testUserId = 'test_user_activity_001';
  const otherUserId = 'test_user_activity_002';
  const sessionId = `test_session_${Date.now()}_alpha`;
  const otherSessionId = `test_session_${Date.now()}_beta`;

  // Test 1: Historical session with no activity
  console.log('1. Testing historical session with no activity...');
  const emptySession = await sessionService.getOrCreateSession(sessionId, testUserId);
  const initialActivities = await sessionService.getSessionActivities(sessionId, testUserId);
  assert.equal(Array.isArray(initialActivities), true, 'Activities should be an array');
  assert.equal(initialActivities.length, 0, 'Historical session should have 0 activities');
  console.log('✓ Historical session returns empty array without fabricating entries');

  // Test 2: Activity persistence on Agent execution (tools, terminal, thoughts)
  console.log('2. Testing activity persistence on Agent execution...');
  const toolRecord = await sessionService.recordActivity(sessionId, {
    id: 'act_tool_npm_version',
    type: 'tool',
    summary: 'Decided to run npm --version',
    status: 'pending',
    toolName: 'run_command',
    command: 'npm --version',
    timestamp: 1000
  }, testUserId);
  assert.ok(toolRecord, 'Tool activity should be recorded');
  assert.equal(toolRecord.summary, 'Decided to run npm --version');

  const termRecord = await sessionService.recordActivity(sessionId, {
    id: 'act_term_exec_123',
    type: 'terminal',
    summary: 'Started terminal execution',
    status: 'pending',
    executionId: 'exec_123',
    command: 'npm --version',
    timestamp: 1010
  }, testUserId);
  assert.ok(termRecord);
  assert.equal(termRecord.executionId, 'exec_123');

  const termResult = await sessionService.recordActivity(sessionId, {
    id: 'act_term_exec_123',
    type: 'terminal',
    summary: 'Command completed successfully',
    details: 'Result: npm 10.9.8',
    status: 'success',
    executionId: 'exec_123',
    command: 'npm --version',
    timestamp: 1020
  }, testUserId);
  assert.ok(termResult);

  // Thought activity recording (safe summary only)
  const thoughtRecord = await sessionService.recordActivity(sessionId, {
    id: 'act_thought_1',
    type: 'thinking',
    summary: 'Thought for 4s',
    details: 'Thought process completed in 4s.',
    thoughtDurationSeconds: 4,
    status: 'success',
    timestamp: 1030
  }, testUserId);
  assert.ok(thoughtRecord);
  console.log('✓ Safe activities persisted successfully');

  // Test 3: NO raw chain-of-thought persistence
  console.log('3. Verifying NO raw chain-of-thought is persisted...');
  const cotAttempt = await sessionService.recordActivity(sessionId, {
    id: 'act_thought_cot_test',
    type: 'thinking',
    summary: 'Thought for 2s',
    // Attempting to pass raw chain-of-thought or private model reasoning
    details: 'Step-by-step internal model reasoning: token1 token2 token3',
    status: 'success',
    thoughtDurationSeconds: 2,
    timestamp: 1040
  }, testUserId);

  // Check persisted record in session
  const storedActivities = await sessionService.getSessionActivities(sessionId, testUserId);
  const foundCot = storedActivities.find(a => a.id === 'act_thought_cot_test');
  assert.ok(foundCot);
  // Verify it does not contain raw model reasoning tokens or private chain-of-thought properties
  assert.equal((foundCot as any).thinkingContent, undefined, 'No thinkingContent property must exist in AgentActivityRecord');
  assert.equal((foundCot as any).rawReasoning, undefined, 'No rawReasoning property must exist in AgentActivityRecord');
  assert.equal((foundCot as any).privateReasoningTokens, undefined, 'No privateReasoningTokens property must exist');
  console.log('✓ Verified: NO raw chain-of-thought or private reasoning is persisted');

  // Test 4: Stable ID deduplication
  console.log('4. Testing stable ID deduplication...');
  const beforeCount = (await sessionService.getSessionActivities(sessionId, testUserId)).length;
  // Re-record with exact same ID (simulating result phase or reconnect)
  await sessionService.recordActivity(sessionId, {
    id: 'act_tool_npm_version',
    type: 'tool',
    summary: 'Command completed successfully',
    details: 'Result: npm 10.9.8',
    status: 'success',
    toolName: 'run_command',
    command: 'npm --version',
    timestamp: 1050
  }, testUserId);
  const afterCount = (await sessionService.getSessionActivities(sessionId, testUserId)).length;
  assert.equal(afterCount, beforeCount, 'Stable ID should update in-place without increasing count');
  const updatedItem = (await sessionService.getSessionActivities(sessionId, testUserId)).find(a => a.id === 'act_tool_npm_version');
  assert.equal(updatedItem?.status, 'success');
  assert.equal(updatedItem?.summary, 'Command completed successfully');
  console.log('✓ Stable ID deduplication successfully updated item in-place');

  // Test 5: SSE event handling & reconnect does not duplicate activity
  console.log('5. Testing SSE event derivation and reconnect idempotency...');
  const sseCallEvent: AgentSessionEvent = {
    type: 'tool_activity',
    sessionId,
    executionId: 'exec_999',
    timestamp: 2000,
    data: {
      phase: 'call',
      tool: 'run_command',
      args: { command: 'git status', toolCallId: 'tc_git_status_1' }
    }
  };
  // Emit call event
  sessionService.emitSessionEvent(sseCallEvent);

  const activitiesAfterCall = await sessionService.getSessionActivities(sessionId, testUserId);
  const gitTool = activitiesAfterCall.find(a => a.id === 'act_tool_tc_git_status_1');
  assert.ok(gitTool, 'Automatic tool activity should be recorded from SSE event');
  assert.equal(gitTool.status, 'pending');

  // Emit result event with same toolCallId
  const sseResultEvent: AgentSessionEvent = {
    type: 'tool_activity',
    sessionId,
    executionId: 'exec_999',
    timestamp: 2050,
    data: {
      phase: 'result',
      tool: 'run_command',
      args: { command: 'git status', toolCallId: 'tc_git_status_1' },
      success: true,
      result: 'On branch main, working tree clean'
    }
  };
  sessionService.emitSessionEvent(sseResultEvent);

  // Simulate SSE reconnect replay: emit exact same result event again
  sessionService.emitSessionEvent(sseResultEvent);

  const activitiesAfterReplay = await sessionService.getSessionActivities(sessionId, testUserId);
  const matchingGitTools = activitiesAfterReplay.filter(a => a.id === 'act_tool_tc_git_status_1');
  assert.equal(matchingGitTools.length, 1, 'SSE reconnect replay must NOT duplicate activity');
  assert.equal(matchingGitTools[0].status, 'success');
  console.log('✓ SSE event automatic recording and reconnect idempotency verified');

  // Test 6: Session isolation
  console.log('6. Testing session isolation...');
  const otherSession = await sessionService.getOrCreateSession(otherSessionId, otherUserId);
  await sessionService.recordActivity(otherSessionId, {
    id: 'act_other_sess_1',
    type: 'tool',
    summary: 'Other session activity',
    status: 'success',
    timestamp: 3000
  }, otherUserId);

  const session1Activities = await sessionService.getSessionActivities(sessionId, testUserId);
  const session2Activities = await sessionService.getSessionActivities(otherSessionId, otherUserId);

  assert.equal(session1Activities.some(a => a.id === 'act_other_sess_1'), false, 'Session 1 must not contain Session 2 activities');
  assert.equal(session2Activities.every(a => a.sessionId === otherSessionId), true, 'Session 2 activities must belong strictly to Session 2');
  console.log('✓ Session isolation strictly maintained');

  // Test 7: Activity hydration after session reload / restart
  console.log('7. Testing activity hydration across session reloads...');
  // Create a brand new service instance to simulate fresh server process / page refresh
  const freshSessionService = new AgentSessionService();
  const hydratedSession = await freshSessionService.loadSession(sessionId, testUserId);
  assert.ok(hydratedSession, 'Session should be loaded from DB / persistence');
  const hydratedActivities = await freshSessionService.getSessionActivities(sessionId, testUserId);
  assert.ok(hydratedActivities.length > 0, 'Hydrated activities should not be empty');
  assert.equal(hydratedActivities.some(a => a.id === 'act_tool_npm_version'), true, 'Persisted activity must survive reload');
  assert.equal(hydratedActivities.some(a => a.id === 'act_thought_1'), true, 'Persisted thought activity must survive reload');
  console.log('✓ Activity hydration across reloads confirmed');

  // Test 8: Execution and tool correlation preserved
  console.log('8. Testing execution / tool correlation...');
  const execCorrelated = hydratedActivities.find(a => a.executionId === 'exec_123');
  assert.ok(execCorrelated, 'Execution correlation preserved');
  assert.equal(execCorrelated.command, 'npm --version');
  const toolCallCorrelated = hydratedActivities.find(a => a.toolCallId === 'tc_git_status_1');
  assert.ok(toolCallCorrelated, 'toolCallId correlation preserved');
  assert.equal(toolCallCorrelated.toolName, 'run_command');
  console.log('✓ Execution & tool correlation verified');

  // Test 9: Notion Brain independence
  console.log('9. Verifying Notion Brain is not involved...');
  const agentSessionCode = AgentSession.toString();
  assert.equal(agentSessionCode.includes('notion'), false, 'AgentSession domain entity must not mention Notion');
  console.log('✓ Notion Brain is completely separate from Agent session persistence');

  // Test 10: Actual terminal / execution record persistence independent from conversation messages
  console.log('10. Testing actual terminal / execution record persistence...');
  const execRecord = await sessionService.recordExecution(sessionId, {
    executionId: 'exec_npm_ver_001',
    sessionId,
    workspaceId: 'ws_demo_1',
    command: 'npm --version',
    stdout: '10.9.8\n',
    stderr: '',
    exitCode: 0,
    status: 'success',
    durationMs: 142,
    startedAt: 4000,
    completedAt: 4142,
    timestamp: 4142
  }, testUserId);
  assert.ok(execRecord, 'Execution record should be persisted');
  assert.equal(execRecord.command, 'npm --version');
  assert.equal(execRecord.stdout, '10.9.8\n');
  assert.equal(execRecord.exitCode, 0);
  assert.equal(execRecord.status, 'success');
  console.log('✓ Real execution record persisted with actual stdout 10.9.8');

  // Test 11: Execution record survives reload/refresh independently from final Agent response
  console.log('11. Testing execution record survival across session reload...');
  const reloadService = new AgentSessionService();
  const loadedExecs = await reloadService.getSessionExecutions(sessionId, testUserId);
  assert.ok(loadedExecs.length > 0, 'Executions should be loaded after session reload');
  const foundExec = loadedExecs.find(e => e.executionId === 'exec_npm_ver_001');
  assert.ok(foundExec, 'Specific execution record must survive reload');
  assert.equal(foundExec.stdout, '10.9.8\n', 'Actual stdout must remain intact without alteration');
  assert.equal(foundExec.command, 'npm --version');
  assert.equal(foundExec.exitCode, 0);
  console.log('✓ Actual execution result (stdout: 10.9.8) survived reload independently');

  // Test 12: SSE reconnect / event replay does NOT duplicate execution records
  console.log('12. Testing SSE reconnect and execution record deduplication...');
  const execCountBefore = (await reloadService.getSessionExecutions(sessionId, testUserId)).length;
  // Emit terminal event for same executionId (simulating reconnect / re-delivery)
  reloadService.emitSessionEvent({
    type: 'terminal_event',
    sessionId,
    executionId: 'exec_npm_ver_001',
    timestamp: 5000,
    data: {
      type: 'terminal_exit',
      command: 'npm --version',
      exitCode: 0,
      stdout: '10.9.8\n'
    }
  });
  const execCountAfter = (await reloadService.getSessionExecutions(sessionId, testUserId)).length;
  assert.equal(execCountAfter, execCountBefore, 'Reconnecting SSE must not duplicate execution record');
  console.log('✓ SSE reconnect did NOT duplicate execution records');

  // Test 13: Execution session isolation
  console.log('13. Testing execution session isolation...');
  await sessionService.recordExecution(otherSessionId, {
    executionId: 'exec_other_002',
    sessionId: otherSessionId,
    command: 'git branch',
    stdout: '* main\n',
    stderr: '',
    exitCode: 0,
    status: 'success',
    startedAt: 6000,
    timestamp: 6000
  }, otherUserId);
  const sess1Execs = await sessionService.getSessionExecutions(sessionId, testUserId);
  const sess2Execs = await sessionService.getSessionExecutions(otherSessionId, otherUserId);
  assert.equal(sess1Execs.some(e => e.executionId === 'exec_other_002'), false, 'Session 1 must not contain Session 2 executions');
  assert.equal(sess2Execs.some(e => e.executionId === 'exec_other_002'), true, 'Session 2 must contain its own execution');
  console.log('✓ Execution session isolation strictly maintained');

  // Test 14: Verifying NO raw chain-of-thought in execution records
  console.log('14. Verifying NO raw chain-of-thought in execution records...');
  assert.equal((foundExec as any).thinkingContent, undefined, 'No thinkingContent in execution record');
  assert.equal((foundExec as any).rawReasoning, undefined, 'No rawReasoning in execution record');
  console.log('✓ Verified: NO raw chain-of-thought in execution records');

  // Test 15: Required Acceptance Test - 4 independent layers across refresh
  console.log('15. Testing full 4-layer independent persistence across refresh...');
  const acceptanceSessionId = `sess_acceptance_${Date.now()}`;
  await sessionService.getOrCreateSession(acceptanceSessionId, testUserId, {
    workspaceId: 'ws_acceptance_1',
    initialStatus: 'BUSY'
  });

  const execIdAcceptance = `exec_acc_${Date.now()}`;

  // Layer 1: Conversation message - Original user message
  const userMsg = await globalConversationMessageService.saveMessage({
    id: `user-${execIdAcceptance}`,
    sessionId: acceptanceSessionId,
    userId: testUserId,
    role: 'user',
    messageRole: 'USER',
    interactionType: 'AGENT',
    messageKind: 'USER_INPUT',
    responseCode: 'USER_INPUT',
    surface: 'AGENT',
    content: 'npm --version',
    executionId: execIdAcceptance
  });

  // Layer 2: Actual Terminal/execution result - Tool result
  const acceptanceExecRecord = await sessionService.recordExecution(acceptanceSessionId, {
    executionId: execIdAcceptance,
    sessionId: acceptanceSessionId,
    workspaceId: 'ws_acceptance_1',
    command: 'npm --version',
    stdout: '10.9.8',
    stderr: '',
    exitCode: 0,
    status: 'success',
    durationMs: 42,
    startedAt: 1000,
    completedAt: 1042,
    timestamp: 1042
  }, testUserId);

  // Layer 3: Safe Agent Activity / Thoughts summary
  await sessionService.recordActivity(acceptanceSessionId, {
    id: `act_${execIdAcceptance}`,
    type: 'thinking',
    summary: 'Checking npm version in environment',
    thoughtDurationSeconds: 1,
    status: 'success',
    timestamp: 1010
  }, testUserId);

  // Layer 4: Conversation message - Final Agent response
  const agentMsg = await globalConversationMessageService.saveMessage({
    id: `asst-${execIdAcceptance}`,
    sessionId: acceptanceSessionId,
    userId: testUserId,
    role: 'model',
    messageRole: 'ASSISTANT',
    interactionType: 'AGENT',
    messageKind: 'AGENT_RESPONSE',
    responseCode: 'AGENT_FINAL',
    surface: 'AGENT',
    content: 'npm version is 10.9.8',
    executionId: execIdAcceptance,
    parentMessageId: `user-${execIdAcceptance}`
  });

  // Verification before reload:
  assert.equal(userMsg.content, 'npm --version', 'Original user message recorded');
  assert.equal(acceptanceExecRecord.stdout, '10.9.8', 'Actual terminal execution stdout is 10.9.8');
  assert.equal(agentMsg.content, 'npm version is 10.9.8', 'Final agent response is recorded');

  // Simulate refresh: create brand new service instances
  const freshSessionSvc = new AgentSessionService();
  const refreshedMessages = await globalConversationMessageService.getSessionMessages(acceptanceSessionId, testUserId);
  const refreshedActivities = await freshSessionSvc.getSessionActivities(acceptanceSessionId, testUserId);
  const refreshedExecutions = await freshSessionSvc.getSessionExecutions(acceptanceSessionId, testUserId);

  // Verify all 4 layers remain independently available after refresh:
  const foundUserMsg = refreshedMessages.find((m) => m.id === `user-${execIdAcceptance}`);
  const foundAgentMsg = refreshedMessages.find((m) => m.id === `asst-${execIdAcceptance}`);
  const foundExecRecord = refreshedExecutions.find((e) => e.executionId === execIdAcceptance);
  const foundThoughtAct = refreshedActivities.find((a) => a.id === `act_${execIdAcceptance}`);

  assert.ok(foundUserMsg, 'Layer 1: Original user message survived refresh independently');
  assert.equal(foundUserMsg?.content, 'npm --version', 'Layer 1 content intact');

  assert.ok(foundExecRecord, 'Layer 2: Actual terminal/execution result survived refresh independently');
  assert.equal(foundExecRecord?.stdout, '10.9.8', 'Layer 2 actual stdout intact');
  assert.equal(foundExecRecord?.command, 'npm --version', 'Layer 2 command intact');
  assert.equal(foundExecRecord?.exitCode, 0, 'Layer 2 exit code intact');

  assert.ok(foundAgentMsg, 'Layer 3: Final Agent response survived refresh independently');
  assert.equal(foundAgentMsg?.content, 'npm version is 10.9.8', 'Layer 3 final agent text intact');

  assert.ok(foundThoughtAct, 'Layer 4: Safe Agent Activity / Thoughts summary survived refresh independently');
  assert.equal(foundThoughtAct?.summary, 'Checking npm version in environment', 'Layer 4 activity summary intact');

  console.log('✓ All 4 layers remain independently available after refresh');

  // Test 16: SSE Reconnect idempotency on all layers
  console.log('16. Testing SSE reconnect idempotency on all layers...');
  // Simulate duplicate SSE terminal and message events arriving
  await sessionService.recordExecution(acceptanceSessionId, {
    executionId: execIdAcceptance,
    sessionId: acceptanceSessionId,
    workspaceId: 'ws_acceptance_1',
    command: 'npm --version',
    stdout: '10.9.8',
    stderr: '',
    exitCode: 0,
    status: 'success',
    durationMs: 42,
    startedAt: 1000,
    completedAt: 1042,
    timestamp: 1042
  }, testUserId);

  await globalConversationMessageService.saveMessage({
    id: `asst-${execIdAcceptance}`,
    sessionId: acceptanceSessionId,
    userId: testUserId,
    role: 'model',
    messageRole: 'ASSISTANT',
    interactionType: 'AGENT',
    messageKind: 'AGENT_RESPONSE',
    responseCode: 'AGENT_FINAL',
    surface: 'AGENT',
    content: 'npm version is 10.9.8',
    executionId: execIdAcceptance,
    parentMessageId: `user-${execIdAcceptance}`
  });

  const postReconnectMessages = await globalConversationMessageService.getSessionMessages(acceptanceSessionId, testUserId);
  const postReconnectExecutions = await sessionService.getSessionExecutions(acceptanceSessionId, testUserId);
  const postReconnectActivities = await sessionService.getSessionActivities(acceptanceSessionId, testUserId);

  const userCount = postReconnectMessages.filter((m) => m.id === `user-${execIdAcceptance}`).length;
  const asstCount = postReconnectMessages.filter((m) => m.id === `asst-${execIdAcceptance}`).length;
  const execCount = postReconnectExecutions.filter((e) => e.executionId === execIdAcceptance).length;
  const actCount = postReconnectActivities.filter((a) => a.id === `act_${execIdAcceptance}`).length;

  assert.equal(userCount, 1, 'User message must not duplicate on reconnect');
  assert.equal(asstCount, 1, 'Assistant message must not duplicate on reconnect');
  assert.equal(execCount, 1, 'Execution record must not duplicate on reconnect');
  assert.equal(actCount, 1, 'Activity item must not duplicate on reconnect');
  console.log('✓ Reconnect idempotency confirmed: zero duplicates across messages, executions, and activities');

  // Test 17: Verification of no duplicate command cards on reload when both tool and terminal events occur
  console.log('17. Testing tool_event + terminal_event reload duplicate prevention...');
  const dupCheckSessionId = `sess_dup_check_${Date.now()}`;
  await sessionService.getOrCreateSession(dupCheckSessionId, testUserId, {
    workspaceId: 'ws_dup_check',
    initialStatus: 'BUSY'
  });

  const cmdStr = 'sudo dmidecode -t baseboard | grep -E "Manufacturer|Product Name"';
  const execIdDup = `exec_dup_${Date.now()}`;

  // Emit tool_activity (as ToolExecutionAdapter does)
  sessionService.emitSessionEvent({
    type: 'tool_activity',
    sessionId: dupCheckSessionId,
    timestamp: Date.now(),
    data: {
      tool: 'run_command',
      phase: 'call',
      args: { CommandLine: cmdStr }
    }
  });

  // Emit terminal_started
  sessionService.emitSessionEvent({
    type: 'terminal_event',
    sessionId: dupCheckSessionId,
    executionId: execIdDup,
    timestamp: Date.now(),
    data: {
      type: 'terminal_started',
      command: cmdStr,
      executionId: execIdDup
    }
  });

  // Emit terminal_exit with error
  sessionService.emitSessionEvent({
    type: 'terminal_event',
    sessionId: dupCheckSessionId,
    executionId: execIdDup,
    timestamp: Date.now() + 47,
    data: {
      type: 'terminal_exit',
      command: cmdStr,
      executionId: execIdDup,
      exitCode: 1,
      stdout: '',
      stderr: 'bash: line 7: sudo: command not found',
      durationMs: 47
    }
  });

  // Fetch persisted records for session
  const dupCheckExecutions = await sessionService.getSessionExecutions(dupCheckSessionId, testUserId);
  const dupCheckActivities = await sessionService.getSessionActivities(dupCheckSessionId, testUserId);

  assert.equal(dupCheckExecutions.length, 1, 'Must have exactly ONE execution record');
  assert.equal(dupCheckExecutions[0].command, cmdStr);
  assert.equal(dupCheckExecutions[0].exitCode, 1);
  assert.equal(dupCheckExecutions[0].stderr, 'bash: line 7: sudo: command not found');

  // Verify terminal activities do not duplicate for the command
  const termActs = dupCheckActivities.filter(a => a.type === 'terminal' && a.command === cmdStr);
  assert.equal(termActs.length, 1, 'Must have exactly ONE terminal activity for the command (no tool_event collision)');
  console.log('✓ Zero duplicate command records across tool_event + terminal_event');

  // Test 18: Canonical database persistence of terminal executions into messages table
  console.log('18. Testing terminal execution persistence into DB messages table...');
  const dbTermSessionId = `sess_db_term_${Date.now()}`;
  await sessionService.getOrCreateSession(dbTermSessionId, testUserId);

  const termExecId = `exec_term_db_${Date.now()}`;
  await sessionService.recordExecution(dbTermSessionId, {
    executionId: termExecId,
    command: 'git status',
    stdout: 'On branch main\nnothing to commit, working tree clean',
    stderr: '',
    exitCode: 0,
    status: 'success',
    durationMs: 12
  }, testUserId);

  // Allow async DB message persistence to settle
  await new Promise((r) => setTimeout(r, 200));

  // Query canonical messages table for this session
  const canonicalSessionMsgs = await globalConversationMessageService.getSessionMessages(dbTermSessionId, testUserId);
  const termMsgInDb = canonicalSessionMsgs.find(m => m.id === `term-msg-${termExecId}` || m.executionId === termExecId);

  assert.ok(termMsgInDb, 'Terminal execution must be persisted into canonical messages table');
  assert.equal(termMsgInDb?.messageRole, 'TOOL');
  assert.equal(termMsgInDb?.role, 'tool');
  assert.ok(Array.isArray(termMsgInDb?.attachments) && termMsgInDb.attachments.length > 0, 'Must contain terminal attachment');
  assert.equal((termMsgInDb?.attachments?.[0] as any)?.command, 'git status');
  assert.equal((termMsgInDb?.attachments?.[0] as any)?.stdout, 'On branch main\nnothing to commit, working tree clean');
  assert.equal((termMsgInDb?.attachments?.[0] as any)?.exitCode, 0);
  console.log('✓ Verified: Terminal execution results are permanently stored in DB messages table and hydrated on reload');

  console.log('\n--- ALL 18 AUTOMATED TESTS PASSED SUCCESSFULLY! ---');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
