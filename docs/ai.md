# People, story and questions (AI)

Burrow can tell you who somebody in a book is, remind you of what happened,
and answer questions about it, without giving away what comes later. It is
**off until you set it up**, and nothing leaves your server until then.

## What you get

- **Underlined names.** People you have met have a dotted line under their
  name about once a page; tap it to see who they are. Turn it off in the
  display settings, under Reading aids. (EPUBs that have been prepared.)
- **Who's this?** Select a name in a book: who they are, how they know the
  others, and when you last saw them.
- **On this page**: who and what the page names, and the chapter so far.
  On a wide screen it stays open beside the text and changes as you turn the
  pages.
- **People and places**: a list that grows as you read.
- **What just happened?**, this chapter so far, or the whole story so far.
- **Previously on…**: after three days away from a book, an offer of a short
  reminder.
- **Ask**: a question about the pages you have read, answered with links to
  the pages it goes by.

In the web reader and the app alike, all of it is behind the button with the
two people, beside the contents. In the app a selected name has **Who's
this?** in the menu over it.

It works for EPUBs, for PDFs with text in them, and for audiobooks that are
[lined up](alignment.md) with their book.

## Setting it up

1. Sign in as the administrator and open **Settings**, then **AI**.
2. Choose a service (below) and paste its key, or its address for one at
   home. The models show by themselves; the ones that suit are at the top.
3. For Google Gemini, choose the plan your key is on, free or paid. Google
   does not tell Burrow. If you never set up billing there, it is the free
   one; [your projects at Google](https://aistudio.google.com/projects) say
   which.
4. Press **Test**. It asks the model something small of the kind it will be
   asked, so what does not work shows here and not halfway through a book.
5. Press **Save**.
6. Open a book in the library and press **Prepare**. You see the price
   first. The server reads the book once, in the background; everybody who
   uses the server then has the people and the story, and nobody pays twice.

Asking works without preparing. Preparing adds the lists, makes the answers
better, and works offline once the book has been downloaded.

## Which service

| | Costs | Where the text goes |
| --- | --- | --- |
| **Google Gemini** | A free plan, or by use once billing is set up | Google. On the free plan Google may use what it is sent to improve its products |
| **OpenRouter** | By use, from credit you put on it | OpenRouter, and whoever runs the model you choose |
| **Anthropic Claude** | By use | Anthropic |
| **OpenAI** | By use | OpenAI |
| **Ollama** | Nothing | Nowhere: a computer of your own |
| **Another service** | Depends | Wherever you point it: anything that speaks the OpenAI way, such as LM Studio, llama.cpp or vLLM |

Subscriptions such as ChatGPT Plus, Claude Pro or Google AI Pro do **not**
include this. Each service has a separate page where you get a key.

With the small models at the top of the list a novel costs somewhere between
a few cents and twenty to prepare, and a question a small part of a cent.

### Ollama at home

Install [Ollama](https://ollama.com) on a computer with a graphics card, get
a model (`ollama pull gemma3:12b` needs about 10 GB of video memory), and let
other computers reach it by starting it with `OLLAMA_HOST=0.0.0.0`. The
address in Burrow is that computer's, such as `192.168.1.20:11434`. It must
be on while a book is prepared or a question asked; afterwards the notes are
on the server. A novel takes half an hour or so. A NAS without a graphics
card can run Burrow, but is too slow for the model itself.

## What it may cost

- **A limit for each month**, in dollars, is set in Settings. When it is
  reached, questions are refused and books wait until the next month. It is
  counted by Burrow from the price of the model, so set a limit at the
  service as well if it has one.
- **Settings, AI** shows the plan, and what was used today and this month:
  requests, tokens and dollars, split into preparing books, questions and
  tests. Each book there shows what it took, and so does every answer.
- **On a free plan** nothing is charged, so no dollars are counted and the
  limit does not apply. What runs out is the number of requests a day.
  Preparing a novel takes a few dozen or more; the number shows before you
  start. When the day's are used up the book waits and goes on by itself.
- With **OpenRouter**, the service's own count for the key shows as well, with
  what is left of the key's limit.
- Burrow counts what it asked itself. If you use the same key elsewhere, only
  the service's own page has it all; Settings links to it.
- You can keep the whole thing to administrators.

## What is sent

- When a book is prepared: its text, a stretch at a time, with the names
  found so far.
- When somebody asks: their question, the summaries and the passages that fit
  it, up to the page they are on. Never anything after it.
- Not sent: who is asking, your highlights and notes, the file itself, or
  anything about other books.

The key is kept in the server's database and never shown again, not even to
administrators. The database backups have it too, so look after those; to be
rid of a key, turn the service off here and remove the key at the service.

## About spoilers

The model is only given the text up to the page you are on, and told to go by
that alone. For a famous book it may know the ending from elsewhere, so
Burrow also takes out sentences with a name that first comes up later in the
book. That is a net with holes: it knows names, not hints. The lists of
people and places are cut off at your page by the apps themselves.

Models make mistakes. Take what they say as you would a friend's memory of
the book, and follow the page links when it matters.

## When something is wrong

- **It says the service is busy, or the free plan is used up.** Free plans
  have limits per minute and per day, and Google's day begins at midnight in
  California. The book waits and goes on by itself.
- **Test says it answered, but not in a way that can be used.** The model is
  too small or not meant for this. Choose one from the top of the list.
- **A name is not found.** It has not come up in the part that was read
  ahead, or the model passed it over. "Who's this?" then asks about it.
- **The wrong person.** Two people share the name; the card lets you pick.
- To start over with another model, press **Remove** on the book, and
  **Prepare** again.
