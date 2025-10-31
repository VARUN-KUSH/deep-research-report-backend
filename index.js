import 'dotenv/config'; // Load environment variables at the very top
import express from 'express';
import OpenAI from "openai";
import nodemailer from 'nodemailer';
import { marked } from 'marked';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from "puppeteer"; // Using full puppeteer
import cors from 'cors';
// Import your utility functions
import {
  getContext,
  instruction2,
  instruction3,
  instruction4,
  getSourcesListInstruction,
  MarketReportSummaryInstruction,
  EkgReportInstruction1,
  EkgReportInstruction2,
  GetSourceListForEkgInstruction,
  CreateAudioSummaryInstruction
} from './utils/context.js';

// --- App & Path Setup ---
const app = express();
app.use(cors()); // Enable CORS for all routes
app.use(express.json()); // Middleware to parse JSON bodies

// Get __dirname equivalent in ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Serve static files (like report.css)
app.use(express.static(path.join(__dirname, 'public')));

// --- OpenAI Client Setup ---
const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  // Note: dangerouslyAllowBrowser: true has been REMOVED.
  // It is not needed and insecure in a backend environment.
});

// --- Nodemailer Transport Setup ---
const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 587,
  secure: false, // TLS
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASS // Use the App Password from .env
  }
});

// --- Helper Functions (Moved outside the route) ---

/**
 * Generates a PDF from HTML content using Puppeteer.
 */
async function generatePDFFromHTML(htmlContent) {
  let browser;
  try {
    // For Azure deployment, especially on Linux, you might need to pass
    // { args: ['--no-sandbox', '--disable-setuid-sandbox'] }
    // The Dockerfile handles the Chromium installation.
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();

    await page.setContent(htmlContent, { waitUntil: "networkidle0" });

    // CSS path for static server
    const cssPath = path.join(__dirname, "public", "styles", "report.css");
    await page.addStyleTag({ path: cssPath });

    const disclaimerText = "This report was generated in its entirety by Artificial Intelligence. It has not been independently verified, reviewed, or edited by a human expert.";
    const footerTemplate = `
      <div style="width: 100%; font-size: 8px; font-family: Arial, sans-serif; text-align: center; padding: 0 40px;">
        ${disclaimerText}
      </div>
    `;

    const pdfBuffer = await page.pdf({
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      footerTemplate: footerTemplate,
      margin: { top: "20mm", right: "20mm", bottom: "20mm", left: "20mm" },
    });

    return pdfBuffer;
  } catch (error) {
    console.error("❌ Error generating PDF:", error);
    throw error;
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

/**
 * Calls the OpenAI API and retries on failure.
 */
async function getApiResponse(config, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      console.log(`Attempt ${attempt}/${retries}: Sending API request for: ${config.input.substring(0, 50)}...`);
      let response = await client.responses.create(config);
      console.log(`Request sent. Response ID: ${response.id}`);

      while (response.status === "queued" || response.status === "in_progress") {
        await new Promise(resolve => setTimeout(resolve, 2000));
        response = await client.responses.retrieve(response.id);
      }

      if (response.status === 'completed') {
        console.log(`✅ Request ${response.id} completed successfully on attempt ${attempt}.`);
        return { ResponseId: response.id, markdown: response.output_text };
      } else {
        throw new Error(`API job failed for response ID ${response.id} with status: ${response.status}`);
      }
    } catch (error) {
      console.error(`❌ Attempt ${attempt} failed: ${error.message}`);
      if (attempt === retries) {
        console.error("All retry attempts failed. Propagating error.");
        throw error;
      }
      console.log(`Retrying in 2 seconds...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

/**
 * Gets a single conversation response (no polling).
 */
async function getCoversationResponse(config) {
  console.log(`Sending API request with input: ${config.input.substring(0, 50)}...`);
  let response = await client.responses.create(config);
  console.log(`Request sent. Response ID: ${response.id}`);
  if (response.status === 'completed') {
    console.log(`✅ Request ${response.id} completed successfully.`);
    return { ResponseId: response.id, markdown: response.output_text };
  } else {
    throw new Error(`API call failed for response ID ${response.id} with status: ${response.status}`);
  }
}

// --- Main API Route ---

// app.post('/api/generate-report', async (req, res) => {

//   const body = req.body;
//   console.log("Received request body:", body);
//   const { recipient_email, industry_name, models } = body;
//   let industryName = industry_name;
//   console.log(`WORKER STARTED: Processing job for ${recipient_email} on industry ${industryName}`);
//   res.status(200).json({ message: "Job processing started." });

// });

 async function runReportGeneration(recipient_email, industry_name, models) {

  try {
   
    let industryName = industry_name;
    console.log(`WORKER STARTED: Processing job for ${recipient_email} on industry ${industryName}`);

    const instruction1 = getContext(industryName);
    let markdownPart1, markdownPart2, markdownPart3, markdownPart4, markdowntop, markdownoflist, industryReportPdfBuffer, ekgReportPdfBuffer;
    let lastResponseId;

    // 2. File handling logic
    async function main() {
      // Use __dirname for a reliable path
      const filePath = path.resolve(__dirname, "_Idea scorecard for chatGPT.pdf");
      const file = await client.files.create({
        file: createReadStream(filePath),
        purpose: "user_data"
      });
      console.log(file);
      return file;
    }

    //storing file id in db

    let fileId = process.env.DEFAULT_FILE_ID || 'file-3RFqN75HL6HpTnZbdWgXDK';
    const checkFileIdExists = async (fileId) => {
      try {
        const file = await client.files.retrieve(fileId);
        console.log("File exists:", file.id);
        return file;
      } catch (error) {
        console.warn("File ID not found or invalid:", error.message);
        return null;
      }
    }

    let file = await checkFileIdExists(fileId);
    if (!file || !file.id) {
      console.log("Uploading file...");
      file = await main().catch(console.error);
      console.log("File ID:", file.id);
      fileId = file.id;
      console.log("New File ID:", fileId);
    }

    // 3. Main OpenAI processing logic (identical to yours)
    try {
      let resp = await client.responses.create({
        model: models[0],
        input: [
          {
            "role": "user",
            "content": [
              { "type": "input_file", "file_id": `${fileId}` },
              { "type": "input_text", "text": `${instruction1}` }
            ]
          }
        ],
        store: true,
        tools: [{ type: "web_search_preview" }],
        reasoning: { "summary": "auto" },
        background: true,
        max_tool_calls: 1,
      });

      console.log("Initial response created:", resp);
      console.log("Response ID:", resp.id);
      lastResponseId = resp.id;

      while (resp.status === "queued" || resp.status === "in_progress") {
        await new Promise(resolve => setTimeout(resolve, 2000));
        resp = await client.responses.retrieve(resp.id);
      }

      console.log("Final status: " + resp.status + "\nOutput:\n" + resp.output_text, "resp>>>", resp);
      markdownPart1 = resp.output_text;
      console.log("Markdown Part 1:", markdownPart1);

      const result2 = await getApiResponse({ model: models[0], previous_response_id: lastResponseId, input: instruction2, store: true, tools: [{ type: "web_search_preview" }], background: true, max_tool_calls: 1 });
      lastResponseId = result2.ResponseId;
      markdownPart2 = result2.markdown;

      const result3 = await getApiResponse({ model: models[0], previous_response_id: lastResponseId, input: instruction3, store: true, tools: [{ type: "web_search_preview" }], background: true, max_tool_calls: 1 });
      lastResponseId = result3.ResponseId;
      markdownPart3 = result3.markdown;

      const result4 = await getApiResponse({ model: models[0], previous_response_id: lastResponseId, input: instruction4, store: true, tools: [{ type: "web_search_preview" }], background: true, max_tool_calls: 1 });
      markdownPart4 = result4.markdown;
      lastResponseId = result4.ResponseId;

      const listSources = await getCoversationResponse({ model: "gpt-5", previous_response_id: lastResponseId, input: getSourcesListInstruction });
      const getSummary = await getCoversationResponse({ model: "gpt-5", previous_response_id: lastResponseId, input: MarketReportSummaryInstruction });
      markdowntop = getSummary.markdown;
      markdownoflist = listSources.markdown;

    } catch (error) {
      console.error("❌ Error during Deep Research API calls:", error);
      // 4. Send JSON error response (instead of Next.js Response)
      return res.status(500).json({ error: "Failed to generate report content from API." });
    }

    // 5. PDF Generation (Industry Report)
    const fullMarkdownReport = [markdowntop, markdownoflist, markdownPart1, markdownPart2, markdownPart3, markdownPart4].join('\n\n---\n\n');
    const fullHtmlContent = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <title>Industry Report: ${industryName}</title>
        <link rel="stylesheet" href="/styles/report.css">
      </head>
      <body>
        <div>${marked(fullMarkdownReport)}</div>
      </body>
      </html>`;

    industryReportPdfBuffer = await generatePDFFromHTML(fullHtmlContent);
    const safeBuffer = Buffer.from(industryReportPdfBuffer);
    const base64Pdf = safeBuffer.toString('base64');

    // 6. EKG Report Generation
    const EkgReport = EkgReportInstruction1(industryName);
    let ekgresp = await client.responses.create({
      model: models[0],
      input: [
        {
          "role": "user",
          "content": [
            {
              "type": "input_file",
              "filename": "industry_report.pdf",
              "file_data": `data:application/pdf;base64,${base64Pdf}`
            },
            {
              "type": "input_text",
              "text": `${EkgReport}`
            }
          ]
        }
      ],
      store: true,
      tools: [{ type: "web_search_preview" }],
      reasoning: { "summary": "auto" },
      background: true,
      max_tool_calls: 1,
    });

    console.log("Response ID:", ekgresp.id);

    while (ekgresp.status === "queued" || ekgresp.status === "in_progress") {
      await new Promise(resolve => setTimeout(resolve, 2000));
      ekgresp = await client.responses.retrieve(ekgresp.id);
    }

    console.log("Final status: " + ekgresp.status + "\nOutput:\n" + ekgresp.output_text, "resp>>>", ekgresp);

    let ekgmarkdownPart1 = ekgresp.output_text;
    const ekgresult2 = await getApiResponse({ model: models[0], previous_response_id: ekgresp.id, input: EkgReportInstruction2, store: true, tools: [{ type: "web_search_preview" }], background: true, max_tool_calls: 1 });
    let ekgmarkdownPart2 = ekgresult2.markdown;
    const ekgListSources = await getCoversationResponse({ model: "gpt-5", previous_response_id: lastResponseId, input: GetSourceListForEkgInstruction });
    let ekgMarkdownSources = ekgListSources.markdown;

    const fullEkgMarkdownReport = [ekgMarkdownSources, ekgmarkdownPart1, ekgmarkdownPart2].join('\n\n---\n\n');
    const fullEkgHtmlContent = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <title>Industry Report: ${industryName}</title>
        <link rel="stylesheet" href="/styles/report.css">
      </head>
      <body>
        <div>${marked(fullEkgMarkdownReport)}</div>
      </body>
      </html>`;

    ekgReportPdfBuffer = await generatePDFFromHTML(fullEkgHtmlContent);
    
        // 2a. Create Summary from Markdown
        // console.log("Generating podcast summary...");
        // const summaryPrompt = `Create a podcast script based on the following research report. Podcast name should be "The Deep-dive by Noah Research". Keep the script's speaking length to around 15 minutes. Structure it as a compelling narrative.

        //           REPORT:
        //           ${fullMarkdownReport}`;

        console.log("Generating podcast summary...");
        const summaryPrompt = `Create a podcast script based on the following research report. Podcast name should be "The Deep-dive by Noah Research".
          
          IMPORTANT: The entire script must be a concise summary, strictly under 4000 characters long, to fit a text-to-speech API limit. This will be a short 3-4 minute audio summary.
          
          Structure it as a compelling narrative.

          REPORT:
          ${fullMarkdownReport}`;

        const summaryResponse = await client.responses.create({
          model: "gpt-5",
          input: [{ role: "user", content: summaryPrompt }],
        });

        const podcastScript = summaryResponse.output_text;
        console.log("✅ Podcast summary script created.", summaryResponse.output_text);

        // 2b. Convert Summary to Audio using OpenAI TTS
        console.log("Generating audio from script...");
        const ttsResponse = await client.audio.speech.create({
          model: "gpt-4o-mini-tts",
          voice: "coral",
          input: podcastScript,
          instructions: "Speak in a cheerful and positive tone."
        });

        const audioBuffer = Buffer.from(await ttsResponse.arrayBuffer());
     
      


    // 7. Email Sending Logic
    if (industryReportPdfBuffer && ekgReportPdfBuffer 
      && audioBuffer
    ) {
      try {
        await transporter.sendMail({
          from: process.env.GMAIL_USER,
          to: recipient_email,
          cc: 'nkapauan@accessholdings.com, agent@noahresearch.com', 
          subject: `Your POV & EKG Reports for ${industryName}`,
          html: `<p>Hello,</p><p>Please find your requested reports attached.</p><p>Regards,<br/>Your NOAH Research Agent</p>`,
          text: `Hello,\n\nPlease find your requested reports attached.\n\nRegards,\nYour NOAH Research Agent`,
          attachments: [
            {
              filename: 'pov_report.pdf',
              content: industryReportPdfBuffer,
              contentType: 'application/pdf'
            },
            {
              filename: 'ekg_report.pdf',
              content: ekgReportPdfBuffer,
              contentType: 'application/pdf'
            },
            {
              filename: 'podcast_summary.mp3',
              content: audioBuffer, // Use the renamed variable
              contentType: 'audio/mpeg'
            }
          ]
        });
        console.log(`Email sent successfully to ${recipient_email}`);
      } catch (emailError) {
        console.error("Error sending email:", emailError);
        // Don't kill the whole request, but log it
      }
    } else {
      console.warn("No PDF buffers generated, not sending email.");
    }

    // 8. Send final success response
    console.log(`✅ WORKER FINISHED: Successfully processed job for ${recipient_email}`);
    // return res.status(200).json({ message: "Job processed successfully." });

  } catch (error) {
    console.error("❌ WORKER FAILED:", error);
    // 9. Send final error response
    // return res.status(500).json({ error: "Job processing failed." });
  }
};

app.post('/api/generate-report', async (req, res) => {
  try {
    const { recipient_email, industry_name, models } = req.body;

    if (!recipient_email || !industry_name || !models) {
      return res.status(400).json({ error: "Missing required fields: recipient_email, industry_name, models" });
    }

    // 1. Log the request
    console.log(`JOB RECEIVED: For ${recipient_email} on industry ${industry_name}`);

    // 2. Send an immediate "Accepted" response to the frontend
    res.status(202).json({
      message: "Your report generation is underway! You can expect to receive an email with your completed report within 3 hours."
    });

    // 3. Start the long-running task in the background.
    // We do NOT 'await' this. This is the "fire-and-forget" part.
    runReportGeneration(recipient_email, industry_name, models);

  } catch (error) {
    // This catch block is only for errors in the *initial* request handling
    // (like parsing req.body). Errors in the background task
    // are handled inside 'runReportGeneration'.
    console.error("❌ Error in /api/generate-report handler:", error);
    res.status(500).json({ error: "Failed to start job." });
  }
});

// --- Start Server ---
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🚀 Server listening on http://localhost:${PORT}`);
});