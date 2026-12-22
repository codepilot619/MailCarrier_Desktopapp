const fs = require("fs");

const greets = ["Hi", "Hello", "Hey"];
const closes = ["Regards,", "Best,", "Thanks,", "Cheers,", "All the best,", "Best regards,", "Thank you,", "Talk soon,"];

const hooks = [
  "I looked at [Company] and the product is the kind of app where AI should sit inside the workflow, not off to the side. That is the work I want.",
  "[Company] is one of the few teams I wanted to write to directly. The product looks real, and it looks like it still has room for a developer who can ship both the app and the AI parts.",
  "I have been reading about [Company] and I think a full-stack person who has already put AI into a live feature would be useful there.",
  "Writing to you at [Company] because the work matches how I like to build: a normal product, with AI only where a user would actually use it.",
  "[Company] keeps coming up while I look for the next full-time role. I build the whole app, and I apply AI in the parts where it saves a person time.",
  "I wanted a straight note to [Company]. I am not looking for a research seat. I want to ship product, and I use AI as part of that.",
  "If [Company] is adding a developer, I would rather say so now than wait on a job board. I build full-stack, and I have been putting AI into features users touch.",
  "[Company] looks like a team that ships. I do too. Most of my recent work is the app itself, plus the AI step inside it.",
  "I am writing to [Company] because I would like the next year to be one product, full time, with AI used in the features and not as a separate demo.",
  "Saw what [Company] is building and it fits the last few things I have shipped: web app on the front, API behind it, and a small AI feature that people can correct.",
  "[Company] is on a short list I made this week. I build full-stack software and I am picky about where AI goes. It has to help the person using the screen.",
  "A plain introduction. I have been looking at [Company], and I think I could help on the product as a full-stack developer who already applies AI in the work.",
  "I do not have a long pitch. [Company] is doing work I understand, and I want a full-time seat building it, including the AI pieces.",
  "Reaching out to [Company] because I would like to work on a product people open every day. I cover the stack, and I add AI where it earns its place.",
  "[Company] seems to care about the product more than the buzzword. That is how I work. Full-stack first, AI when it makes the feature better.",
  "I put [Company] aside to write to properly. I am a full-stack developer, and the AI I ship is tied to a button, a screen, or a queue, not a notebook.",
  "If someone at [Company] is still reading cold notes, here is mine. I build the app end to end and I apply AI inside it.",
  "[Company] looks like the right size of problem for me. I can own a feature from the page to the database, and I can add an AI step without making the rest of the app worse.",
  "I have been choosing teams carefully. [Company] is one I would join full time. I write the product, and I use AI as a tool inside that product.",
  "This is a direct note to [Company]. I build web software for a living, and lately that includes AI features that a human still checks.",
  "I like what [Company] is putting in front of users. I build that kind of software: interface, API, data, and an AI assist where it saves time.",
  "[Company] is hiring energy I can feel from the outside, so I am writing instead of waiting. Full-stack is my job. Applying AI in the product is how I have been working.",
  "One reason I am writing to [Company]: I am good at the unglamorous part, wiring an AI feature into the real app so it does not fall over.",
  "I keep a list of products I would work on. [Company] is on it. I am a full-stack developer and I apply AI in the features, then I stay to fix what breaks.",
  "A short note from a developer who wants a full-time role at [Company]. I build the product, and I treat AI as one part of the feature, not the whole story.",
  "[Company] looks like a place where a full-stack developer can still touch the whole feature. That is what I want, including the AI piece.",
  "I am not sending this to a long list. [Company] is a product I understand, and I build products like it, with AI added after the basic flow works.",
  "Writing because [Company] seems to be in the stage where one more builder matters. I can do the web app and the AI feature in the same stretch of work.",
  "[Company] has the kind of users who notice a bad AI answer. I have shipped those features with a way for a person to edit or ignore the result.",
  "I wanted [Company] to hear from me before I take another contract. I am looking for full-time product work, full-stack, with AI applied in the app.",
  "The short version for [Company]: I build the screens, the API, and the data, and I add AI where a user is stuck doing the same task by hand.",
  "I have followed [Company] enough to know I should just write. I am a full-stack developer. The AI work I want is inside your product, next to the normal features.",
  "[Company] is building something I can picture myself maintaining. I ship full-stack, and I am careful with AI: useful, checked, and easy to turn down.",
  "If [Company] needs someone who will still be here after the first AI demo, that is the work I like. I build the feature, then I watch how people use it.",
  "A note for [Company]. I spend my days on web products, and I apply AI in the spots where it removes a boring step for the user.",
  "I am looking at full-time roles and [Company] is one I would take seriously. I am full-stack, and I have been applying AI in production features.",
  "[Company] feels like a team that wants the feature finished. I work that way. The page, the API, the storage, and the AI call all have to land together.",
  "I wrote to [Company] because I would like my next job to be one product, remote, full time. I build full-stack and I apply AI in the product itself.",
  "People at [Company] seem close to the product. I work better that way. I can take a feature, including an AI step, and get it in front of users.",
  "This is for whoever reads hiring mail at [Company]. I build web apps end to end, and I apply AI where it helps the person on the other side of the screen.",
];

const identities = [
  "I'm [Name]. I call the work AI-applied full-stack: I still write the product, and I put a model to work inside a real feature.",
  "I'm [Name], an AI-applied full-stack developer. A web UI on the front, Node or Python behind it, and an AI step only when the task is repetitive.",
  "I'm [Name]. Full-stack is the job. AI is how I speed up a feature once the normal path already works.",
  "I'm [Name]. I have been an AI-applied full-stack developer for the recent stretch of my work: shipping the app, then teaching one part of it to draft, sort, or search.",
  "I'm [Name]. I am not an AI researcher. I am the person who puts a model behind a button and makes sure the rest of the app still behaves.",
  "I'm [Name], full-stack, with the last few roles spent applying AI in customer-facing features.",
  "I'm [Name]. I build the interface and the API, and I use AI for the part a person would otherwise copy and paste all day.",
  "I'm [Name]. AI-applied, in the practical sense: I pick the task, wire the model, and leave a human able to fix the answer.",
  "I'm [Name]. Most weeks I am in React, Node, and a database. Some of those weeks also include an AI feature that has to survive real users.",
  "I'm [Name]. I learned full-stack the long way, and I added AI by shipping it, not by collecting course certificates.",
  "I'm [Name]. I like owning a slice of product. Lately that slice includes an AI assist next to the ordinary forms and lists.",
  "I'm [Name], an AI-applied full-stack developer looking for one full-time team.",
  "I'm [Name]. I write TypeScript across the stack, and I add AI when it shortens a task the user already hates.",
  "I'm [Name]. The title I use is AI-applied full-stack. It means I ship the feature, model included, and I stay for the bugs.",
  "I'm [Name]. I have shipped search, draft, and sorting features with a model in the middle, and I still do the ordinary product work around them.",
  "I'm [Name]. I am comfortable being the person who both designs the screen and checks why the model returned nonsense.",
  "I'm [Name]. Full-stack developer. The AI part is applied: prompts, tools, and a fallback when the model is wrong.",
  "I'm [Name]. I treat AI like any other dependency. It has a timeout, a log, and a way for the user to continue without it.",
  "I'm [Name]. I have been building web products and, more recently, putting AI into the ones that had a clear repetitive job to remove.",
  "I'm [Name]. If you need someone who can talk to the model and also fix the SQL, that is the overlap I work in.",
];

const proofs = [
  "On the last product I owned, people could accept, edit, or throw away an AI draft. The draft was never sent on its own.",
  "A recent feature sorted incoming requests with a model, then let a person change the label. The queue got shorter and nobody lost the override.",
  "I have taken a feature from an empty screen to production, including the AI call, the failure case, and the bit where a user says the answer is wrong.",
  "One thing I keep repeating: the boring path has to work with the AI switched off. I build that first.",
  "I have sat with support teams and watched which AI suggestions they actually used. Then I cut the ones they skipped.",
  "Last release I worked on, the AI wrote a first pass and a person finished it. That split is the one I trust.",
  "I log the bad answers. If a prompt starts wasting people's time, I change it or I remove it.",
  "I have wired models into existing apps without rewriting the whole product. The old screens stayed. One step got faster.",
  "A project I finished recently used AI to pull fields out of messy text, then showed the fields for a human to confirm before save.",
  "I am used to saying what I am doing this week, and to saying when the AI part is the thing that slipped.",
  "I estimate my own work. If a feature needs three days, I do not call it an afternoon because a model wrote some of the code.",
  "I review what I generate. AI helps me move, and I still read the diff before it ships.",
  "Customers on the last app could ignore the suggestion and do the task by hand. That escape hatch mattered.",
  "I have debugged a slow AI feature by caching the boring calls and leaving the model only on the step that needed it.",
  "I write tests around the parts that must not change when the model wording changes.",
  "I have paired with a founder who wanted every screen to be AI. We kept three features. Those three got used.",
  "The work I am proud of is quiet: a draft that saves someone ten minutes, and a page that still loads when the model is down.",
  "I have cleaned up prompts the same way I clean up code, by deleting lines that do not change the result.",
  "I can talk about tradeoffs without a slide. Cost per call, bad answers, and what the user does next.",
  "I have maintained a feature after launch, which is where AI work usually gets honest.",
];

const facts = [
  "I am based in [Country] and I work remote. For a full-time role, 3,000 USD per month is the rate I am asking.",
  "I live in [Country]. Hours can overlap with yours. Full time, the number is 3,000 USD a month.",
  "Based in [Country], fully remote. If the role is full time, I am at 3,000 USD per month.",
  "I work from [Country]. I am looking for full time, at 3,000 USD per month.",
  "Home base is [Country]. I can do regular calls. Full-time pay I am aiming for is 3,000 USD monthly.",
  "I am in [Country] and I have been working remote for a while. Full time would be 3,000 USD per month.",
  "Writing from [Country]. Overlap is fine. For full time I want 3,000 USD a month.",
  "I am based in [Country]. No office needed. Full-time rate: 3,000 USD per month.",
  "[Country] is where I work from. I want one full-time role, at 3,000 USD per month.",
  "I am in [Country], remote. If we talk about full time, 3,000 USD per month is the figure.",
];

const details = [
  "I answer messages the same day, and I would rather ask a short question than guess for a week.",
  "I keep a simple list of what is done and what is stuck, so you are not waiting on a status meeting to find out.",
  "I can work with a designer, or without one, if the screen just needs to be clear.",
  "I have worked with small teams where I was the only person on the feature, and I am fine with that.",
  "I write in plain English. If something is late, you hear it from me before the deadline.",
  "I use Git properly, small changes, and I do not disappear into a branch for two weeks.",
  "I am fine on a camera for a daily, and fine working quietly the rest of the day.",
  "I read the existing code before I suggest a rewrite. Most of the time the rewrite is the wrong idea.",
  "I have joined codebases that were already messy and made one path reliable before touching the rest.",
  "I document the AI feature in a few lines: what it does, what it must not do, and how to turn it off.",
  "I would rather ship a smaller feature this week than promise a platform next quarter.",
];

const asks = [
  "If you are adding someone, I can do a short call this week. My resume is attached.",
  "Worth a look at the resume? If the range and the work both fit, I am free for a 15-minute call.",
  "If this is close to what you need, tell me and I will send times. Resume is attached.",
  "Happy to do a small practical task if that is how you hire. Resume is on this email.",
  "If [Company] is not hiring, no need to reply. If you are, I would like twenty minutes.",
  "A short call is enough to see if I am the right person. I attached my resume.",
  "If you want, I can walk through one feature I shipped and how the AI part was kept in check.",
  "Tell me if the timing is wrong and I will not follow up. If it is right, I am ready to talk.",
  "I attached the resume. If the stack is off, just say so and I will leave it there.",
  "If someone on the team is already hiring for this, I would like to be in that pile with a real conversation.",
  "I can start a paid trial week if that is easier than a long interview. Resume is attached.",
  "If you are the wrong person, I would be grateful for a pointer. If you are the right one, I am around this week.",
];

const bodies = [];
for (let i = 0; i < 200; i += 1) {
  const body = [
    `${greets[i % greets.length]} [Recipient],`,
    "",
    hooks[i % hooks.length],
    "",
    identities[i % identities.length],
    "",
    proofs[(i * 3) % proofs.length],
    "",
    facts[(i * 7) % facts.length],
    "",
    details[i % details.length],
    "",
    asks[(i * 5) % asks.length],
    "",
    closes[i % closes.length],
    "[Name]",
  ].join("\n");
  bodies.push(body);
}

const unique = new Set(bodies);
if (unique.size !== 200) throw new Error(`expected 200 unique bodies, got ${unique.size}`);
for (const body of bodies) {
  for (const token of ["[Recipient]", "[Name]", "[Company]", "[Country]", "3,000 USD"]) {
    if (!body.includes(token)) throw new Error(`missing ${token}`);
  }
}

const out = "E:\\\\ai-fullstack-bodies.txt";
const text = `${bodies.join("\n---\n")}\n`;
fs.writeFileSync(out, text, "utf8");
const fallback = "D:\\\\MailCarrier_Desktopapp\\\\ai-fullstack-bodies.txt";
fs.writeFileSync(fallback, text, "utf8");
console.log("wrote", bodies.length, fs.statSync(out).size);
