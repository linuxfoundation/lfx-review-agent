// Copyright The Linux Foundation and each contributor to LFX.
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import agent from "../dist/review-operations.compiled.js";

const started = "2026-11-30T12:00:00Z";
const notice = `<!-- lfx-review-agent:session review=1 started=${started} -->\nReviewing.`;
const body = "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=1 -->\nFinding";
const user = { login: "lfx-one" };
function sandbox(env = {}) {
  const comments = [], reviews = [], labels = new Set();
  const pr = { state: "open", author_association:"MEMBER", head: {sha:"old"}, base:{sha:"base"} };
  const paged = rows => async ({page, per_page}) => rows.slice((page - 1) * per_page, page * per_page);
  const tools = {
    lfx_one_github_pulls_get: async () => pr, lfx_one_github_issues_list_comments: paged(comments), lfx_one_github_pulls_list_reviews: paged(reviews),
    lfx_one_github_issues_create_comment: async ({body}) => { const row={id:comments.length+1, user, body, created_at:started}; comments.push(row); return row; },
    lfx_one_github_issues_update_comment: async ({comment_id,body}) => { comments.find(c=>c.id===comment_id).body=body; },
    lfx_one_github_issues_add_labels: async () => labels.add("pending"), lfx_one_github_issues_remove_label: async () => labels.delete("pending"),
    lfx_one_github_pulls_create_review: async (r) => { const state = {APPROVE:"APPROVED", COMMENT:"COMMENTED", REQUEST_CHANGES:"CHANGES_REQUESTED"}[r.event];
      const row={...r,user,state,id:reviews.length+1,html_url:"/reviews/" + (reviews.length+1)}; reviews.push(row);return row; },
  };
  async function call(action,args={}) {
    const input={repo:"example",pull_number:5,review_number:1,started,comment_id:1,action,...args};
    const task={tools,env:{REVIEWER_LOGIN:user.login, ...env}};
    let machine=agent.getStateMachine();
    let result=machine.step({type:"start",input:[agent.inputSchema.parse(input),task]});
    while(result.type==="await"){
      let next;
      try {next={type:"resolve",value:await result.promise};}
      catch(error){next={type:"reject",value:error};}
      const state=JSON.parse(JSON.stringify(machine.get(),(_,v)=>v===task?{$task:true}:v),(_,v)=>v?.$task?task:v);
      machine=agent.getStateMachine();machine.set(state);result=machine.step(next);
    }
    if(result.type==="throw")throw result.error ?? result.value;
    assert.equal(result.type,"return");
    return JSON.parse(result.value.text);
  }
  return {pr,tools,comments,reviews,labels,call};
}
test("a push invalidates the check; findings can still publish on the reviewed commit", async()=>{
  for(const event of ["COMMENT","REQUEST_CHANGES"]) {
    const {pr,call,reviews,labels}=sandbox();
    await call("claim",{notice});
    const original=await call("check");
    pr.head={sha:"new"};
    const review={event,body:body+"\nNew commits were pushed while this review ran; this review covers old only.",commit_id:"old",
      comments:[{path:"a",line:2,body:"Keep this finding"}]};
    const fresh=await call("submit",{checked:original.checked,review});
    assert.equal(fresh.status,"checked");assert.equal(reviews.length,0);
    await assert.rejects(call("submit",{checked:fresh.checked,review:{...review,event:"APPROVE"}}));
    assert.equal((await call("submit",{checked:fresh.checked,review})).status,"submitted");
    assert.deepEqual(reviews[0].comments,review.comments);
    await call("finish",{recap:"The finding still applies to old."});
    assert.equal(labels.has("pending"),true);
  }
});
test("exclusion and size revocations can run before claiming without posting a notice",async()=>{
  for(const marker of ["excluded rule=vendor","too-large"]) {
    const {call,comments,reviews}=sandbox();
    const review={commit_id:"old",event:"REQUEST_CHANGES",body:`<!-- lfx-review-agent:${marker} -->\nPrior approval revoked.`};
    await assert.rejects(call("revoke",{review:{...review,event:"APPROVE"}}));
    await call("revoke",{review});
    assert.equal(comments.length,0);assert.equal(reviews.length,1);
  }
});
test("lost response recovers the existing review; failed write can be retried after fresh checks",async()=>{
  for(const accepted of [true,false]) {
    const {tools,call,reviews}=sandbox();
    await call("claim",{notice});
    const args={checked:(await call("check")).checked,review:{event:"REQUEST_CHANGES",commit_id:"old",body}};
    const send=tools.lfx_one_github_pulls_create_review;
    tools.lfx_one_github_pulls_create_review=async(r)=>{if(accepted) await send(r);throw Error("HTTP 502")};
    await assert.rejects(call("submit",args),/502/);
    tools.lfx_one_github_pulls_create_review=send;
    const check=await call("check");
    const result=await call("submit",{...args,checked:check.checked});
    assert.equal(result.status,accepted?"already_submitted":"submitted");
    assert.equal(reviews.length,1);
  }
});
test("later exclusion prevents a write and concurrent claims edit only the losing notice",async()=>{
  const {call,comments,reviews}=sandbox();
  const claims=await Promise.all([call("claim",{notice}),call("claim",{notice})]);
  assert.deepEqual(claims.map(x=>x.status),["owner","superseded"]);
  assert.match(comments[1].body,/superseded/);
  const args={review:{body,commit_id:"old",event:"APPROVE"},checked:(await call("check")).checked};
  comments.push({id:3,user,body:"<!-- lfx-review-agent:excluded rule=vendor -->"});
  const change=await call("submit",args);
  assert.equal(change.excluded,true);
  await assert.rejects(call("submit",{...args,checked:change.checked}));
  assert.equal(reviews.length,0);
});

test("finish posts the recap and retains pending when HEAD is unavailable", async()=>{
  const {call,tools,comments,labels}=sandbox();
  await call("claim",{notice});
  const {checked}=await call("check");
  await call("submit",{checked,review:{commit_id:"old",event:"COMMENT",body}});
  tools.lfx_one_github_pulls_get=async()=>{throw Error("unavailable")};
  const result=await call("finish",{recap:"author recap"});
  assert.equal(comments[0].body,notice+"\n\n---\n\n<!-- lfx-review-agent:summary -->\nauthor recap");
  assert.equal(labels.has("pending"),true);assert.equal(result.warnings.length,1);
});

test("correct a misrecorded verdict once and link the corrected review", async () => {
  const {call, reviews, pr, tools} = sandbox();
  await call("claim", {notice});
  const review = {event:"REQUEST_CHANGES", body, commit_id:"old"};
  reviews.push({id:17, state:"COMMENTED", body, commit_id:"old", user});
  tools.lfx_one_github_pulls_create_review = async payload => {
    assert.deepEqual(payload.comments ?? [], []);
    const row = {...payload, id:18, state:"CHANGES_REQUESTED", user, html_url:"/reviews/18"};
    reviews.push(row);
    throw Error("502 after GitHub accepted the correction");
  };
  const args = {corrects_id:17, review};
  const {checked} = await call("correct", args);
  pr.head = {sha:"new"};
  const fresh = await call("correct", {...args, checked});
  assert.equal(fresh.status, "checked");
  await assert.rejects(call("correct", {...args, review:{...review,event:"APPROVE"}, checked:fresh.checked}), /New commits/);
  await assert.rejects(call("correct", {...args, checked:fresh.checked}), /502/);
  assert.equal((await call("correct", args)).review.id, 18);
  tools.lfx_one_github_issues_remove_label = async () => {throw Error("HTTP 404")};
  const finished = await call("finish", {recap:"Changes requested."});
  assert.equal(finished.review_url, "/reviews/18");
  assert.deepEqual(finished.warnings, []);
  assert.equal(reviews.length, 2);
});

test("claim and recovery use later pages of comments and reviews", async () => {
  const {call, comments, reviews} = sandbox();
  for (let id=1; id<=100; id++) comments.push({id, user, body:"Earlier comment"});
  comments.push({id:101, user, body:notice});
  assert.equal((await call("claim", {notice})).status, "superseded");
  for (let id=1; id<=100; id++) reviews.push({id, user, body:"Earlier review"});
  reviews.push({id:101, user, body, commit_id:"old", state:"APPROVED"});
  const recovered = await call("check", {comment_id:101, review_count:12});
  assert.equal(recovered.review.id, 101);
});

test("claim stops on an unexpected identity or when the reread and recovery label both fail", async () => {
  const {call, tools, labels} = sandbox();
  const post = tools.lfx_one_github_issues_create_comment;
  tools.lfx_one_github_issues_create_comment = async () => ({user:{login:"other"}});
  await assert.rejects(call("claim", {notice}), /author/);
  assert.equal(labels.size, 0);
  tools.lfx_one_github_issues_create_comment = post;
  tools.lfx_one_github_issues_list_comments = async () => {throw Error("unavailable")};
  tools.lfx_one_github_issues_add_labels = async () => {throw Error("unavailable")};
  await assert.rejects(call("claim", {notice}), /both failed/);
});

const tooLarge = "<!-- lfx-review-agent:too-large -->";
const revocation = tooLarge + "\nMy earlier approval no longer counts. A human review is needed.";

test("a claimed size revocation survives a lost response and finishes only the winning notice", async () => {
  const {call, pr, comments, reviews, tools, labels} = sandbox();
  reviews.push({id:1, user, body:"<!-- lfx-review-agent:review -->", state:"APPROVED", commit_id:"old"});
  comments.push({id:1, user, body:"Earlier conversation"});
  const claim = await call("claim", {notice});
  assert.equal((await call("claim", {notice})).status, "superseded");
  const run = {comment_id:claim.comment_id, review_count:1};
  const {checked} = await call("check", run);
  pr.changed_files = 301;
  pr.head = {sha:"new"};
  const review = {event:"REQUEST_CHANGES", commit_id:"new", body:revocation};
  const fresh = await call("submit", {...run, checked, review});
  assert.equal(fresh.status, "checked");
  const args = {...run, checked:fresh.checked, review};
  tools.lfx_one_github_pulls_create_review = async payload => {
    reviews.push({...payload, id:2, user, state:"CHANGES_REQUESTED", submitted_at:started, html_url:"/reviews/2"});
    throw Error("502 after GitHub accepted the revocation");
  };
  await assert.rejects(call("submit", args), /502/);
  assert.equal(reviews.length, 2);
  assert.equal(reviews[1].event, "REQUEST_CHANGES");
  assert.equal(reviews[1].commit_id, "new");
  assert.equal(reviews[1].body, revocation.replace(tooLarge, tooLarge + " <!-- lfx-review-agent:review-of review=1 -->"));
  reviews.push({id:3, user, state:"CHANGES_REQUESTED", body:revocation, submitted_at:started});
  assert.equal((await call("check", run)).review.id, 2);
  assert.equal((await call("submit", args)).status, "already_submitted");
  const recap = "My earlier approval no longer counts. A human review is needed.";
  assert.equal((await call("finish", {...run, recap})).review_url, "/reviews/2");
  assert.equal(comments[0].body, "Earlier conversation");
  assert.equal(comments[1].body, notice + "\n\n---\n\n<!-- lfx-review-agent:summary -->\n" + recap);
  assert.match(comments[2].body, /superseded/);
  assert.equal(labels.size, 0);
  assert.equal(reviews.length, 3);
});

test("a size change before an approval correction can still revoke the earlier live approval", async () => {
  const {call, pr, reviews, comments} = sandbox();
  reviews.push({id:1, user, state:"APPROVED", body:"<!-- lfx-review-agent:review -->", commit_id:"old"});
  await call("claim", {notice});
  const original = {event:"APPROVE", body, commit_id:"old"};
  const finding = {path:"a", line:2, body:"Keep this finding"};
  reviews.push({id:2, user, ...original, state:"COMMENTED", comments:[finding]});
  const args = {corrects_id:2, review:original};
  const {checked} = await call("correct", args);
  pr.changed_files = 301;
  const fresh = await call("correct", {...args, checked});
  assert.equal(fresh.status, "checked");
  await assert.rejects(call("correct", {...args, checked:fresh.checked}), /too large/);
  const result = await call("correct", {...args, checked:fresh.checked,
    review:{event:"REQUEST_CHANGES", commit_id:"old", body:revocation}});
  assert.equal(result.verified, true);
  assert.equal(result.review.state, "CHANGES_REQUESTED");
  assert.ok(reviews.at(-1).body.includes("<!-- lfx-review-agent:review-of review=1 -->"));
  assert.deepEqual(reviews[1].comments, [finding]);
  const recap = "The earlier approval was revoked. A human review is needed.";
  await call("finish", {recap});
  assert.ok(comments[0].body.endsWith(recap));
});

test("another run's size revocation prevents a duplicate and cannot finish the winning notice", async () => {
  const {call, pr, reviews, comments} = sandbox();
  await call("claim", {notice});
  pr.changed_files = 301;
  const {checked} = await call("check");
  const review = {event:"REQUEST_CHANGES", commit_id:"old", body:revocation};
  reviews.push({id:1, user, state:"CHANGES_REQUESTED", submitted_at:started, body:revocation.replace(
    tooLarge, tooLarge + " <!-- lfx-review-agent:review-of review=2 -->")});
  const fresh = await call("submit", {checked, review});
  assert.equal(fresh.status, "checked");
  assert.equal(fresh.sizeRevoked, true);
  await assert.rejects(call("submit", {checked:fresh.checked, review}), /Recheck/);
  await assert.rejects(call("finish", {recap:"A human review is needed."}), /Missing submitted review/);
  assert.equal(reviews.length, 1);
  assert.equal(comments[0].body, notice);
});

for (const action of ["submit", "correct"]) {
  for (const [reason, env, size, revoke] of [
    ["qualified review-only entry", "other/example, LiNuXFoUnDaTiOn/EXAMPLE "],
    ["bare review-only entry", " EXAMPLE , unrelated"],
    ["line limit", "", {additions:19999, deletions:2}],
    ["file limit", "", {changed_files:301}],
    ["review comment limit", "", {review_comments:151}],
    ["own size revocation at start", "", {}, true],
  ]) {
    test(action + " withholds approval for " + reason + " and keeps the findings", async () => {
      const {call, pr, reviews, comments} = sandbox({REVIEW_ONLY_REPOS:env});
      if (revoke) {
        reviews.push({id:1, user, body:revocation, state:"CHANGES_REQUESTED", submitted_at:started});
        for (let id=2; id<=10; id++) reviews.push({id, user, body:"Unrelated", submitted_at:started});
      }
      const run = {review_count:reviews.length};
      await call("claim", {notice});
      Object.assign(pr, size);
      const finding = {path:"a", line:2, body:"Keep this finding"};
      const review = {event:"APPROVE", commit_id:"old", body};
      if (action === "correct")
        reviews.push({id:17, user, ...review, state:"COMMENTED", comments:[finding], submitted_at:started});
      const priorCount = reviews.length;
      const args = {...run, corrects_id:17, review};
      const check = await call(action, args);
      await assert.rejects(call(action, {...args, checked:check.checked}), env ? /Review-only/ : /too large/);
      assert.equal(reviews.length, priorCount);
      const explanation = env ? "A maintainer must approve this review-only repository." : "A human review is needed because the PR became too large.";
      if (action === "submit") {
        await assert.rejects(call("finish", {...run, recap:explanation}), /Missing submitted review/);
        const cut = body.indexOf("\n");
        const withheld = {...review, event:"COMMENT", comments:[finding],
          body:body.slice(0, cut) + "\n<!-- lfx-review-agent:approval-withheld -->\n" + explanation + body.slice(cut)};
        await call("submit", {...run, checked:check.checked, review:withheld});
        assert.equal(reviews.at(-1).body, withheld.body);
      }
      assert.deepEqual(reviews.at(-1).comments, [finding]);
      await call("finish", {...run, recap:explanation});
      assert.ok(comments[0].body.endsWith(explanation));
    });
  }
}

test("approval is allowed at the limits and ignores unrelated repositories and size markers", async () => {
  for (const [repo, list] of [["example", "other/example, example-two"], ["none", " NoNe "], ["example", ""]]) {
    for (const action of ["submit", "correct"]) {
      const {call, pr, reviews} = sandbox({REVIEW_ONLY_REPOS:list});
      await call("claim", {repo, notice});
      Object.assign(pr, {additions:19999, deletions:1, changed_files:300, review_comments:150});
      reviews.push({id:1, user, body:revocation, submitted_at:"2026-11-30T11:59:59Z"},
        {id:2, user:{login:"other"}, body:revocation, submitted_at:started},
        {id:3, user, body:"`" + tooLarge + "`", submitted_at:started});
      const review = {event:"APPROVE", body, commit_id:"old"};
      if (action === "correct") reviews.push({id:17, user, ...review, state:"COMMENTED"});
      const args = {repo, corrects_id:17, review};
      const {checked} = await call(action, args);
      assert.equal((await call(action, {...args, checked})).review.state, "APPROVED");
    }
  }
});

for (const [description, stamped, correctedState, otherRun] of [
  ["original A1 body", false, "CHANGES_REQUESTED", false],
  ["stamped A1 body", true, "CHANGES_REQUESTED", false],
  ["misrecorded correction", true, "COMMENTED", false],
  ["another run already revoked", true, "CHANGES_REQUESTED", true],
]) {
  test("correcting a COMMENTED size revocation: " + description, async () => {
    const {call, pr, reviews, comments, tools} = sandbox();
    reviews.push({id:1, user, state:"APPROVED", body:"<!-- lfx-review-agent:review -->", commit_id:"old"});
    await call("claim", {notice});
    pr.changed_files = 301;
    const send = tools.lfx_one_github_pulls_create_review;
    let state = "COMMENTED";
    tools.lfx_one_github_pulls_create_review = async payload => {
      const row = await send(payload);
      Object.assign(row, {state, submitted_at:started, html_url:"/reviews/" + row.id});
      return row;
    };
    const review = {event:"REQUEST_CHANGES", body:revocation, commit_id:"old"};
    const first = await call("submit", {review, checked:(await call("check")).checked});
    const recap = "The earlier approval no longer counts. A human review is needed.";
    await assert.rejects(call("finish", {recap}), /CHANGES_REQUESTED/);
    assert.equal(comments[0].body, notice);
    if (otherRun) reviews.push({id:3, user, state:"CHANGES_REQUESTED", body:revocation, submitted_at:started, html_url:"/reviews/3"});
    state = correctedState;
    const args = {corrects_id:first.review.id, review:{...review, body:stamped ? first.review.body : review.body}};
    const check = await call("correct", args);
    assert.equal(check.sizeRevoked, otherRun);
    if (otherRun) {
      assert.equal(check.sizeReviewUrl, "/reviews/3");
      await assert.rejects(call("correct", {...args, checked:check.checked}), /Recheck/);
      assert.equal((await call("finish", {recap})).review_url, "/reviews/3");
      assert.ok(comments[0].body.endsWith(recap));
    } else {
      const corrected = await call("correct", {...args, checked:check.checked});
      assert.equal(reviews.at(-1).body, first.review.body);
      if (correctedState === "CHANGES_REQUESTED") {
        assert.equal((await call("correct", args)).status, "already_submitted");
        assert.equal((await call("finish", {recap})).review_url, corrected.review.html_url);
        assert.ok(comments[0].body.endsWith(recap));
      } else {
        await assert.rejects(call("correct", args), /already attempted/);
        await assert.rejects(call("finish", {recap}), /CHANGES_REQUESTED/);
        assert.equal(comments[0].body, notice);
      }
    }
    assert.equal(reviews.length, 3);
  });
}

test("claim rejects embedded workflow state before posting the start notice", async () => {
  const {call, comments, labels} = sandbox();
  for (const extra of [
    "<!-- lfx-review-agent:session review=2 started=" + started + " -->",
    "&lt;!-- lfx-review-agent:excluded rule=vendor --&gt;",
    "    <!-- lfx-review-agent:request comment=12 -->",
    "Questions, problems, or feedback:", "*➡️ This auto-review agent is a preview.",
  ]) {
    await assert.rejects(call("claim", {notice:notice + "\n" + extra}), /workflow/);
  }
  assert.equal(comments.length, 0);
  assert.equal(labels.size, 0);
});

test("quoted session headers count toward the number but never own a finish", async () => {
  const header = notice.split("\n")[0];
  const encoded = header.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const quotes = ["Quoted below\n" + header, "~~~\nexample\n~~~\n" + encoded,
    "Quote: " + header, header + " (example)", header.replace(started, "yesterday")];
  for (const text of quotes) {
    const counted = sandbox();
    counted.comments.push({id:1, user, body:text, created_at:started, updated_at:started});
    assert.equal((await counted.call("claim", {notice})).status, "superseded");
  }

  const {call, comments} = sandbox();
  const claim = await call("claim", {notice});
  assert.equal(claim.status, "owner");
  for (const text of quotes) comments.push({id:comments.length + 1, user, body:text});
  const before = structuredClone(comments);
  const run = {comment_id:claim.comment_id};
  await call("submit", {...run, checked:(await call("check", run)).checked, review:{event:"COMMENT", body, commit_id:"old"}});
  await call("finish", {...run, recap:"Ready for human review."});
  assert.deepEqual(comments.slice(1), before.slice(1));
  assert.ok(comments[0].body.endsWith("Ready for human review."));

  const racing = sandbox();
  racing.comments.push({id:1, user, body:encoded.replace(started, "2026-11-30T11:59:00Z")});
  assert.equal((await racing.call("claim", {notice})).status, "superseded");
});

test("finish validates recap text before editing and retries with one generated summary", async () => {
  const {call, comments, labels, tools} = sandbox();
  const quoted = "`&lt;!-- lfx-review-agent:excluded rule=vendor --&gt;`";
  const startNotice = notice + "\nExample: " + quoted;
  await call("claim", {notice:startNotice});
  await call("submit", {checked:(await call("check")).checked, review:{event:"COMMENT", body, commit_id:"old"}});
  let edits = 0;
  const edit = tools.lfx_one_github_issues_update_comment;
  tools.lfx_one_github_issues_update_comment = async args => { edits++; return edit(args); };
  for (const recap of ["<!-- lfx-review-agent:cap -->", "&lt;!-- lfx-review-agent:summary --&gt;",
    "    <!-- lfx-review-agent:excluded rule=vendor -->"]) {
    await assert.rejects(call("finish", {recap}), /workflow/);
  }
  assert.equal(edits, 0);
  assert.equal(comments[0].body, startNotice);
  assert.equal(labels.has("pending"), true);
  const recap = "Quoted example: " + quoted + "\n\n*Questions, problems, or feedback: see the help page.*";
  await call("finish", {recap});
  await call("finish", {recap});
  assert.equal(comments[0].body, startNotice + "\n\n---\n\n<!-- lfx-review-agent:summary -->\n" + recap);
});

test("an inflated count never skips an accepted review, even on a page boundary", async () => {
  for (const count of [1, 99, 100, 101, 200]) {
    const {call, tools, reviews} = sandbox();
    await call("claim", {notice});
    reviews.push({id:1, user, body, state:"APPROVED", commit_id:"old", html_url:"/review/1"});
    for (let id=2; id<=count; id++) reviews.push({id, user, body:"Other review", state:"COMMENTED"});
    const pages = [];
    const list = tools.lfx_one_github_pulls_list_reviews;
    tools.lfx_one_github_pulls_list_reviews = args => { pages.push(args.page); return list(args); };
    const recovered = await call("submit", {review_count:100000, checked:"previous",
      review:{event:"APPROVE", body, commit_id:"old"}});
    assert.equal(recovered.status, "already_submitted");
    assert.equal(recovered.verified, true);
    assert.equal(recovered.review.html_url, "/review/1");
    assert.equal(reviews.length, count);
    assert.deepEqual(pages, Array.from({length:Math.floor(count/100)+1}, (_, i) => i+1));
  }
});

test("the check returns decision state after a retarget and recognizes a recent own exclusion", async () => {
  const {call, pr, reviews, comments} = sandbox();
  await call("claim", {notice});
  comments.push({id:2, user, body:"private conversation"});
  pr.base = {sha:"base", ref:"main"};
  pr.body = "private PR body";
  const approved = {id:1, user, body:"<!-- lfx-review-agent:review -->", state:"APPROVED", submitted_at:started};
  reviews.push(approved, {...approved, id:2, body:"Unmarked review", state:"CHANGES_REQUESTED"});
  const {checked, liveVerdict} = await call("check");
  assert.equal(liveVerdict, "APPROVED");
  pr.base = {sha:"new-base", ref:"maintenance"};
  reviews.push({...approved, id:3, state:"CHANGES_REQUESTED", body:"&lt;!-- lfx-review-agent:excluded rule=vendor --&gt;"});
  const review = {body, event:"APPROVE", commit_id:"old"};
  const latest = await call("submit", {checked, review});
  assert.equal(latest.liveVerdict, "CHANGES_REQUESTED");
  assert.equal(latest.excluded, true);
  assert.deepEqual(latest.pr.base, pr.base);
  assert.doesNotMatch(JSON.stringify(latest), /private conversation|private PR body|excluded rule|Unmarked review/);
  await assert.rejects(call("submit", {checked:latest.checked, review}), /excluded/);
  assert.equal(reviews.length, 3);
});

test("revoke checks the current open HEAD, and a moved HEAD cannot publish a withheld approval", async () => {
  const {call, pr, reviews} = sandbox();
  const review = {event:"REQUEST_CHANGES", body:revocation, commit_id:"old"};
  pr.state = "closed";
  await assert.rejects(call("revoke", {review}), /PR changed/);
  pr.state = "open"; pr.head.sha = "new";
  await assert.rejects(call("revoke", {review}), /PR changed/);
  await call("claim", {notice});
  const withheld = {event:"COMMENT", body:body+"\n<!-- lfx-review-agent:approval-withheld -->", commit_id:"old"};
  await assert.rejects(call("submit", {checked:(await call("check")).checked, review:withheld}), /New commits/);
  assert.equal(reviews.length, 0);
});

test("a correction cannot rewrite the original body or elevate a withheld approval", async () => {
  const {call, reviews} = sandbox();
  await call("claim", {notice});
  const original = {id:7, user, body, commit_id:"old", state:"COMMENTED"};
  reviews.push(original);
  for (const text of [body + "\nEdited", body + "\n<!-- lfx-review-agent:approval-withheld -->"]) {
    if (text.includes("approval-withheld")) original.body = text;
    await assert.rejects(call("correct", {corrects_id:7, review:{body:text, commit_id:"old", event:"APPROVE"}}), /Correction requires/);
  }
  assert.equal(reviews.length, 1);
});

test("an ambiguous start without a response ID restores pending and preserves both notices", async () => {
  const {call, comments, tools, labels} = sandbox();
  comments.push({id:1,user,body:notice});
  const post = tools.lfx_one_github_issues_create_comment;
  tools.lfx_one_github_issues_create_comment = async args => { await post(args); return {user}; };
  await assert.rejects(call("claim", {notice}), /Cannot identify/);
  assert.deepEqual(comments.map(c=>c.body), [notice, notice]);
  assert.equal(labels.has("pending"), true);
  tools.lfx_one_github_issues_create_comment = async () => ({user:{login:"other"}});
  await assert.rejects(call("claim", {notice}), /got other, expected lfx-one/);
});

test("the helper verifies a complete write directly and rereads an incomplete receipt once", async () => {
  for (const incomplete of [false,true]) {
    const {call, tools, reviews} = sandbox();
    await call("claim", {notice});
    const {checked} = await call("check");
    const send = tools.lfx_one_github_pulls_create_review, list = tools.lfx_one_github_pulls_list_reviews;
    let reads = 0;
    tools.lfx_one_github_pulls_list_reviews = args => { reads++; return list(args); };
    tools.lfx_one_github_pulls_create_review = async args => {
      const row = await send(args);
      return incomplete ? {id:row.id} : row;
    };
    const result = await call("submit", {checked, review:{event:"APPROVE", body, commit_id:"old"}});
    assert.equal(result.verified, true);
    assert.equal(result.review.html_url, reviews[0].html_url);
    assert.equal(reads, incomplete ? 2 : 1);
    assert.equal(reviews.length, 1);
  }
});

test("submit and correct require current GitHub membership for approval", async () => {
  for (const action of ["submit", "correct"]) {
    const {call, pr, reviews} = sandbox();
    await call("claim", {notice});
    const review = {event:"APPROVE", body, commit_id:"old"};
    if (action === "correct") reviews.push({id:8, user, ...review, state:"COMMENTED"});
    const args = {review, corrects_id:8};
    let check = await call(action, args);
    for (const association of ["CONTRIBUTOR", undefined]) {
      pr.author_association = association;
      check = await call(action, {...args, checked:check.checked});
      assert.equal(check.status, "checked");
      await assert.rejects(call(action, {...args, checked:check.checked}), /organization member/);
    }
    assert.equal(reviews.length, action === "correct" ? 1 : 0);
    pr.author_association = "OWNER";
    check = await call(action, args);
    assert.equal((await call(action, {...args, checked:check.checked})).review.state, "APPROVED");
  }
});

test("GitHub notice time bounds the history check and a future claim cannot post", async () => {
  const {call, comments, reviews} = sandbox();
  const future = "2099-01-01T00:00:00Z";
  await assert.rejects(call("claim", {started:future, notice:notice.replace(started, future)}), /future/);
  assert.equal(comments.length, 0);
  const later = "2026-11-30T12:00:30Z";
  await call("claim", {started:later, notice:notice.replace(started, later)});
  reviews.push({id:2, user, body:"<!-- lfx-review-agent:excluded rule=test -->", state:"CHANGES_REQUESTED", submitted_at:started});
  assert.equal((await call("check", {started:later})).excluded, true);
});

test("escaped markers round-trip and a fenced header cannot be submitted", async () => {
  const {call, reviews, pr} = sandbox();
  await call("claim", {notice});
  pr.head.sha = "new";
  const {checked} = await call("check");
  const escaped = body.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const send = text => call("submit", {checked, review:{event:"COMMENT", body:text, commit_id:"old"}});
  await assert.rejects(send(escaped + "\n&lt;!-- lfx-review-agent:approval-withheld --&gt;"), /New commits/);
  await assert.rejects(send("```" + body), /Missing review-of/);
  assert.equal(reviews.length, 0);
  await send(escaped);
  assert.equal(reviews[0].body, body);
  assert.equal((await send(escaped)).status, "already_submitted");
});

test("correct posts a literal review for a legacy escaped original", async () => {
  const {call, reviews} = sandbox();
  await call("claim", {notice});
  reviews.push({id:1, user, state:"COMMENTED", commit_id:"old",
    body:body.replaceAll("<", "&lt;").replaceAll(">", "&gt;")});
  const args = {corrects_id:1, review:{event:"REQUEST_CHANGES", commit_id:"old", body}};
  const {checked} = await call("correct", args);
  await call("correct", {...args, checked});
  assert.equal(reviews.length, 2);
  assert.equal(reviews[1].state, "CHANGES_REQUESTED");
  assert.equal(reviews[1].body, body);
});

test("claim allows one minute of clock skew", async t => {
  const now = Date.parse(started);
  t.mock.method(Date, "now", () => now);
  for (const seconds of [30, 60, 90]) {
    const {call, comments} = sandbox();
    const time = new Date(now + seconds * 1000).toISOString();
    const claim = call("claim", {started:time, notice:notice.replace(started, time)});
    if (seconds <= 60) assert.equal((await claim).status, "owner");
    else await assert.rejects(claim, /Review start is in the future/);
    assert.equal(comments.length, seconds <= 60 ? 1 : 0);
  }
});

// Guild's shape for a tool result over about 73,000 characters. Synthetic data only.
function project(tools, drop = 0) {
  for (const name of ["lfx_one_github_issues_list_comments", "lfx_one_github_pulls_list_reviews"]) {
    const list = tools[name];
    tools[name] = async args => { const rows = await list(args);
      return {_meta:{originalChars:84000, projected:true, projectedChars:73000, resultId:"result-1", totalItems:rows.length}, items:rows.slice(drop)}; };
  }
}
test("claim, check, submit and finish read projected comments and reviews across pages", async () => {
  const {call, tools, comments, reviews, labels} = sandbox();
  project(tools);
  for (let id=1; id<=100; id++) comments.push({id, user:{login:"bot"}, body:"Large bot comment"});
  const claim = await call("claim", {notice});
  assert.equal(claim.status, "owner");
  assert.equal(claim.comment_id, 101);
  const {checked} = await call("check", {comment_id:101});
  for (let id=1; id<=100; id++) reviews.push({id, user:{login:"bot"}, state:"COMMENTED", body:"Bot review"});
  const submitted = await call("submit", {comment_id:101, checked, review:{event:"COMMENT", commit_id:"old", body}});
  assert.equal(submitted.status, "submitted");
  assert.equal((await call("submit", {comment_id:101, checked, review:{event:"COMMENT", commit_id:"old", body}})).status, "already_submitted");
  const finished = await call("finish", {comment_id:101, recap:"Done."});
  assert.equal(finished.review_url, "/reviews/101");
  assert.equal(labels.has("pending"), false);
});
test("a projected list missing items fails closed and claims nothing", async () => {
  const {call, tools, comments, labels} = sandbox();
  project(tools, 1);
  await assert.rejects(call("claim", {notice}), /issues_list_comments returned a projected list with 0 of 1 items/);
  assert.equal(labels.has("pending"), true);
  assert.equal(comments.length, 1);
  assert.doesNotMatch(comments[0].body, /superseded/);
  await assert.rejects(call("check"), /issues_list_comments returned a projected list with 0 of 1 items/);
});
test("a projected review list missing items stops check", async () => {
  const {call, tools} = sandbox();
  await call("claim", {notice});
  const list = tools.lfx_one_github_pulls_list_reviews;
  tools.lfx_one_github_pulls_list_reviews = async args => ({_meta:{projected:true, totalItems:3}, items:await list(args)});
  await assert.rejects(call("check"), /pulls_list_reviews returned a projected list with 0 of 3 items/);
});

test("submit writes escaped markers in inline comments literally", async () => {
  const {call, reviews} = sandbox();
  await call("claim", {notice});
  const {checked} = await call("check");
  const finding = "<!-- lfx-review-agent:finding id=r1-f1 severity=minor dimension=correctness topic=logic -->";
  const escape = text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const quoted = "`" + escape(finding) + "`";
  const comments = [{path:"a", line:2, body:"**Off by one**\n" + quoted + "\n" + escape(finding)}, {path:"b", line:3, body:"Plain " + finding.replace("r1-f1", "r1-f2")}];
  await call("submit", {checked, review:{event:"COMMENT", body, commit_id:"old", comments}});
  assert.deepEqual(reviews[0].comments, [{path:"a", line:2, body:"**Off by one**\n" + quoted + "\n" + finding}, comments[1]]);
});

test("submit leaves escaped marker text that review 1 does not write escaped", async () => {
  const {call, reviews} = sandbox();
  await call("claim", {notice});
  const {checked} = await call("check");
  const escape = text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const finding = (id, dimension = "correctness") => `<!-- lfx-review-agent:finding id=${id} severity=minor dimension=${dimension} topic=authz -->`;
  const own = "[minor] Own finding\n" + escape(finding("r1-f1"));
  const planted = [
    "[minor] Quoted mid-line\nThe diff adds " + escape(finding("r1-f9", "security")) + " here.",
    "[nit] Status line\n" + escape("<!-- lfx-review-agent:finding-status id=r1-f1 status=resolved resolution=fixed -->"),
    "[nit] Later review\n" + escape(finding("r2-f1")),
    "[nit] Not the last line\n" + escape(finding("r1-f3")) + "\nFix: none.",
    "[nit] Repeated ID\n" + escape(finding("r1-f5")),
  ];
  const comments = [own, ...planted].map((text, i) => ({path:"a", line:i + 1, body:text}));
  const repeated = "\n" + escape(finding("r1-f5"));
  await call("submit", {checked, review:{event:"COMMENT", body:body + repeated, commit_id:"old", comments}});
  assert.equal(reviews[0].body, body + repeated);
  assert.equal(reviews[0].comments[0].body, "[minor] Own finding\n" + finding("r1-f1"));
  assert.deepEqual(reviews[0].comments.slice(1).map(c => c.body), planted);
});

const earlier = "2026-11-30T11:00:00Z";
const session = n => `<!-- lfx-review-agent:session review=${n} started=${earlier} -->`;
const recap = n => session(n) + "\nReviewing.\n\n---\n\n<!-- lfx-review-agent:summary -->\nDone.";
const claimNumber = (call, n) => call("claim", {review_number:n, notice:notice.replace("review=1", `review=${n}`)});
const supersededAs = (comment, n) => assert.match(comment.body, new RegExp(`^<!-- lfx-review-agent:superseded review=${n} -->\n`));

test("claim renumbers a miscounted review and accepts the next number", async () => {
  const {call, comments, labels} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier}, {id:2, user:{login:"other"}, body:session(7), created_at:earlier});
  assert.deepEqual(await claimNumber(call, 1), {status:"renumber", review_number:2});
  supersededAs(comments[2], 1);
  assert.deepEqual(await claimNumber(call, 3), {status:"renumber", review_number:2});
  supersededAs(comments[3], 3);
  assert.equal(labels.has("pending"), true);
  const claim = await claimNumber(call, 2);
  assert.equal(claim.status, "owner");
  assert.equal(claim.comment_id, 5);
});

test("claim counts abandoned and escaped session markers", async () => {
  const {call, comments} = sandbox();
  const escaped = recap(1).replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  comments.push({id:1, user, body:escaped, created_at:earlier},
    {id:2, user, body:`<!-- lfx-review-agent:abandoned review=2 started=${earlier} -->\nThat review did not finish.`, created_at:earlier});
  assert.deepEqual(await claimNumber(call, 2), {status:"renumber", review_number:3});
  assert.equal((await claimNumber(call, 3)).status, "owner");
});

test("claim counts markers the way Step 1.5 does", async () => {
  const {call, comments} = sandbox();
  const legacy = recap(2).replace(earlier, "2026-11-30T11:00:00+00:00");
  comments.push({id:1, user, body:"Quoted\n" + recap(1), created_at:earlier}, {id:2, user, body:legacy, created_at:earlier},
    {id:3, user, body:"```\n" + session(9) + "\n```", created_at:earlier});
  assert.deepEqual(await claimNumber(call, 1), {status:"renumber", review_number:3});
  assert.equal((await claimNumber(call, 3)).status, "owner");
});

test("a miscount never claims past a running start", async () => {
  const {call, comments} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier},
    {id:2, user, body:session(3) + "\nReviewing.", created_at:earlier, updated_at:"2026-11-30T11:20:00Z"});
  assert.equal((await claimNumber(call, 2)).status, "superseded");
  assert.match(comments[2].body, /A concurrent review is already running/);

  const hung = sandbox();
  hung.comments.push({id:1, user, body:recap(1), created_at:earlier},
    {id:2, user, body:session(3) + "\nReviewing.", created_at:earlier, updated_at:"2026-11-30T11:10:00Z"});
  assert.deepEqual(await claimNumber(hung.call, 2), {status:"renumber", review_number:4});
});

test("a 5xx renumber rewrite failure is retried once, then leaves the pending label", async () => {
  const retried = sandbox();
  retried.comments.push({id:1, user, body:recap(1), created_at:earlier});
  const edit = retried.tools.lfx_one_github_issues_update_comment;
  let attempts = 0;
  retried.tools.lfx_one_github_issues_update_comment = async args => { if (++attempts === 1) throw Error("502 Bad Gateway"); return edit(args); };
  assert.deepEqual(await claimNumber(retried.call, 1), {status:"renumber", review_number:2});
  assert.equal(attempts, 2);
  supersededAs(retried.comments[1], 1);
  assert.equal(retried.labels.has("pending"), true);

  const {call, comments, labels, tools} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier});
  attempts = 0;
  tools.lfx_one_github_issues_update_comment = async () => { attempts++; throw Error("502 Bad Gateway"); };
  await assert.rejects(claimNumber(call, 1), /502/);
  assert.equal(attempts, 2);
  assert.equal(labels.has("pending"), true);
  // The reused number has a finished review, so no sweep closes out this notice.
  assert.ok(comments[1].body.startsWith(session(1).replace(earlier, started)));

  const denied = sandbox();
  denied.comments.push({id:1, user, body:recap(1), created_at:earlier});
  attempts = 0;
  denied.tools.lfx_one_github_issues_update_comment = async () => { attempts++; throw Error("403 Forbidden"); };
  await assert.rejects(claimNumber(denied.call, 1), /403/);
  assert.equal(attempts, 1);
  assert.equal(denied.labels.has("pending"), true);

  const both = sandbox();
  both.comments.push({id:1, user, body:recap(1), created_at:earlier});
  both.tools.lfx_one_github_issues_update_comment = async () => { throw Error("502 Bad Gateway"); };
  both.tools.lfx_one_github_issues_add_labels = async () => { throw Error("502 Bad Gateway"); };
  await assert.rejects(claimNumber(both.call, 3), /both failed/);
});

test("a claim whose number another run used after the gates is superseded", async () => {
  const {call, comments, labels} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier}, {id:2, user, body:recap(2), created_at:"2026-11-30T12:00:30Z"});
  assert.deepEqual(await claimNumber(call, 2), {status:"superseded"});
  supersededAs(comments[2], 2);
  assert.equal(labels.has("pending"), true);
});

test("a claim with the next number is superseded when another run finished after the gates", async () => {
  // A hung start that gate B skipped finishes after the gates: the number is next, the history is not.
  const {call, comments, labels} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier, updated_at:"2026-11-30T12:00:30Z"});
  assert.deepEqual(await claimNumber(call, 2), {status:"superseded"});
  assert.match(comments[1].body, /Another review started or finished/);
  assert.equal(labels.has("pending"), true);

  // A miscount that lands on the number after a run claimed and finished since the gates.
  const counted = sandbox();
  counted.comments.push({id:1, user, body:recap(1), created_at:earlier}, {id:2, user, body:recap(2), created_at:"2026-11-30T12:00:30Z"});
  assert.deepEqual(await claimNumber(counted.call, 3), {status:"superseded"});
  supersededAs(counted.comments[2], 3);
});

test("a comment without created_at is dated by updated_at", async () => {
  const {call, comments} = sandbox();
  comments.push({id:1, user, body:recap(1), updated_at:earlier});
  assert.equal((await claimNumber(call, 2)).status, "owner");
});

test("a claim that reuses a running start's number is superseded", async () => {
  const {call, comments} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier},
    {id:2, user, body:session(2) + "\nReviewing.", created_at:earlier, updated_at:"2026-11-30T11:50:00Z"});
  assert.equal((await claimNumber(call, 2)).status, "superseded");
  assert.match(comments[2].body, /A concurrent review is already running/);
});

test("a claim with the next number is superseded while another review runs", async () => {
  const {call, comments, labels} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier},
    {id:2, user, body:session(2) + "\nReviewing.", created_at:earlier, updated_at:"2026-11-30T11:50:00Z"});
  assert.deepEqual(await claimNumber(call, 3), {status:"superseded"});
  assert.match(comments[2].body, /A concurrent review is already running/);
  assert.equal(labels.has("pending"), true);
});

test("a claim that reuses a hung start's number is renumbered", async () => {
  const {call, comments} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier}, {id:2, user, body:session(2) + "\nReviewing.", created_at:earlier});
  assert.deepEqual(await claimNumber(call, 2), {status:"renumber", review_number:3});
  assert.equal((await claimNumber(call, 3)).status, "owner");
});

test("a review that finished after the gates stops a renumber", async () => {
  const {call, comments} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier, updated_at:"2026-11-30T12:00:30Z"});
  assert.deepEqual(await claimNumber(call, 1), {status:"superseded"});
  assert.match(comments[1].body, /Another review started or finished/);
});

test("a failed withdrawal keeps the pending label", async () => {
  for (const verdict of ["stale", "concurrent"]) {
    const {call, comments, labels, tools} = sandbox();
    comments.push({id:1, user, body:recap(1), created_at:earlier},
      verdict === "stale" ? {id:2, user, body:recap(2), created_at:"2026-11-30T12:00:30Z"}
        : {id:2, user, body:session(2) + "\nReviewing.", created_at:earlier, updated_at:"2026-11-30T11:50:00Z"});
    let attempts = 0;
    tools.lfx_one_github_issues_update_comment = async () => { attempts++; throw Error("503 Service Unavailable"); };
    await assert.rejects(claimNumber(call, 2), /503/);
    assert.equal(attempts, 2);
    assert.equal(labels.has("pending"), true);
  }
});

test("a renumber at the attempt cap stops the claim and removes the label", async () => {
  const {call, comments, labels} = sandbox();
  for (let n = 1; n <= 10; n++) comments.push({id:n, user, body:recap(n), created_at:earlier});
  labels.add("pending");
  assert.deepEqual(await claimNumber(call, 10), {status:"capped"});
  supersededAs(comments[10], 10);
  assert.match(comments[10].body, /already had 10 auto-reviews/);
  assert.equal(labels.has("pending"), false);
});

test("the cap check leaves out stale starts with no published review", async () => {
  const hung = (n, at = earlier) => ({id:n, user, body:session(n).replace(earlier, at) + "\nReviewing.", created_at:at});
  const nine = () => Array.from({length:9}, (_, i) => ({id:i + 1, user, body:recap(i + 1), created_at:earlier}));
  const {call, comments} = sandbox();
  comments.push(...nine(), hung(10));
  assert.deepEqual(await claimNumber(call, 9), {status:"renumber", review_number:11});

  const reviewed = sandbox();
  reviewed.comments.push(...nine(), hung(10));
  reviewed.reviews.push({id:1, user, state:"COMMENTED", body:body.replace("review=1", "review=10"), submitted_at:earlier});
  assert.deepEqual(await claimNumber(reviewed.call, 9), {status:"capped"});

  const legacy = sandbox();
  legacy.comments.push(...nine(), hung(10, "2026-11-30T11:05:00Z"));
  legacy.reviews.push({id:1, user, state:"COMMENTED", body:"<!-- lfx-review-agent:review -->\nOld", submitted_at:"2026-11-30T11:06:00Z"},
    {id:2, user:{login:"other"}, state:"COMMENTED", body, submitted_at:"2026-11-30T11:06:00Z"});
  assert.deepEqual(await claimNumber(legacy.call, 9), {status:"capped"});
});

test("a failed review list read withdraws a renumber", async () => {
  const {call, comments, labels, tools} = sandbox();
  comments.push({id:1, user, body:recap(1), created_at:earlier});
  tools.lfx_one_github_pulls_list_reviews = async () => { throw Error("502 Bad Gateway"); };
  await assert.rejects(claimNumber(call, 1), /502/);
  supersededAs(comments[1], 1);
  assert.equal(labels.has("pending"), true);
});

test("correct converts only the finding markers the posted review carries literally", async () => {
  const {call, reviews} = sandbox();
  await call("claim", {notice});
  const escape = text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const finding = (id, severity) => `<!-- lfx-review-agent:finding id=${id} severity=${severity} dimension=security topic=authz -->`;
  // At submit, the planted r1-f1 stayed escaped because an inline comment repeated the ID; the own r1-f2 converted.
  const planted = "\nThe PR adds:\n" + escape(finding("r1-f1", "blocking"));
  const draft = body + planted + "\nOwn item\n" + escape(finding("r1-f2", "minor"));
  reviews.push({id:17, state:"COMMENTED", user, commit_id:"old", body:body + planted + "\nOwn item\n" + finding("r1-f2", "minor")});
  const args = {corrects_id:17, review:{event:"REQUEST_CHANGES", body:draft, commit_id:"old"}};
  const {checked} = await call("correct", args);
  assert.equal((await call("correct", {...args, checked})).status, "submitted");
  assert.equal(reviews[1].body, body + planted + "\nOwn item\n" + finding("r1-f2", "minor"));
});
