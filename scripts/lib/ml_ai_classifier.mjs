/**
 * 3-Tier ML & AI Role Classifier with JD-Body Keyword Engine & Buzzword Exclusion
 *
 * Tier 1: Core ML/AI titles (title itself signals the role, confidence: high)
 * Tier 2: Borderline titles (Data Scientist, Data Engineer, SWE/Backend/FullStack, PM, QA)
 *         -> ML/AI only if JD body confirms (>= 1 hit for Data/PM/QA, >= 2 hits for SWE/Backend/FullStack)
 * Tier 3: Explicitly excluded (Data Analyst, BI Analyst/Dev, Reporting Analyst, Business Analyst, DBA)
 *         unless >= 1 real ML/AI keyword appears in JD body
 *
 * Negative / Buzzword Exclusion:
 * Ignores non-technical AI buzzwords ("AI-powered company", "using ChatGPT/Copilot for productivity")
 * and drops non-tech leaks (Marketing/Campaigns, Tax/Accounting, Gov Affairs, Training, Recruiting).
 */

const TIER1_PATTERNS = [
  { role: 'mle', label: 'ML Engineer', regex: /\b(machine learning engineer|ml engineer|mle|deep learning engineer|nlp engineer|computer vision engineer)\b/i },
  { role: 'genai_llm', label: 'GenAI / LLM Engineer', regex: /\b(generative ai engineer|genai engineer|llm engineer|prompt engineer|conversational ai engineer|chatbot developer|ai agent engineer)\b/i },
  { role: 'ai_engineer', label: 'AI Engineer', regex: /\b(ai engineer|ai software engineer|ai\/ml specialist|ai\/ml engineer|applied ai architect|ai deployment)\b/i },
  { role: 'mlops', label: 'MLOps / Platform', regex: /\b(mlops engineer|ml platform engineer|ml infrastructure engineer)\b/i },
  { role: 'research_scientist', label: 'Research / Applied Scientist', regex: /\b(ai research scientist|ml research scientist|applied scientist|ai researcher|research engineer|research scientist)\b/i },
  { role: 'ai_architect', label: 'AI Solutions Architect', regex: /\b(ai solutions architect|ml solutions architect|ai solutions strategist)\b/i },
  { role: 'robotics_ml', label: 'Robotics (ML/Perception)', regex: /\b(robotics engineer)\b/i }
];

const TIER2_PATTERNS = [
  { role: 'data_scientist', label: 'Data Scientist', regex: /\b(data scientist|member of data staff)\b/i, minHits: 1 },
  { role: 'data_engineer_ml', label: 'ML Data Engineer', regex: /\b(data engineer)\b/i, minHits: 1 },
  { role: 'swe_ml', label: 'SWE (ML-Adjacent)', regex: /\b(software engineer|backend engineer|backend developer|full stack|fullstack|member of technical staff)\b/i, minHits: 2 },
  { role: 'ai_pm', label: 'AI Product Manager', regex: /\b(product manager)\b/i, minHits: 1 },
  { role: 'qa_ml', label: 'ML QA / Evaluation', regex: /\b(qa engineer|test engineer|evaluator)\b/i, minHits: 1 }
];

const TIER3_EXCLUDE_REGEX = /\b(data analyst|bi analyst|bi developer|business intelligence|reporting analyst|business analyst|business operations analyst|database administrator|dba)\b/i;

const NON_TECH_DROP_REGEX = /\b(campaign|paid media|marketing|communication|corporate affairs|government affairs|tax|accounting|royalty|entrepreneur in residence|arena operations|community & events|filmmaking|language training|cyber security trainer|outreach internship|solutions consultant|recruiter|sales|solar|clean transportation|impact assessment|sustainability|water for good|supply chain|procurement|human resources|hr intern)\b/i;

const BUZZWORD_STRIP_REGEX = /\b(ai-powered company|ai-native culture|leveraging ai tools like chatgpt|using chatgpt|using copilot|assist with writing|ai tools for productivity)\b/gi;

const ML_AI_KEYWORD_BANK = [
  // Frameworks & Libraries
  { tag: 'TensorFlow', rx: /\btensorflow\b/i },
  { tag: 'PyTorch', rx: /\bpytorch\b/i },
  { tag: 'scikit-learn', rx: /\bscikit-learn\b/i },
  { tag: 'Keras', rx: /\bkeras\b/i },
  { tag: 'Hugging Face', rx: /\bhugging\s*face\b/i },
  { tag: 'JAX', rx: /\bjax\b/i },
  { tag: 'XGBoost', rx: /\bxgboost\b/i },
  { tag: 'LightGBM', rx: /\blightgbm\b/i },

  // Core ML Concepts
  { tag: 'Model Training', rx: /\bmodel training\b/i },
  { tag: 'Model Deployment', rx: /\b(model deployment|deploy models?|productionize ml)\b/i },
  { tag: 'Model Serving', rx: /\b(model serving|inference pipeline|model evaluation|model drift|model monitoring)\b/i },
  { tag: 'Feature Engineering', rx: /\b(feature engineering|feature store|feature pipelines?|hyperparameter tuning)\b/i },

  // GenAI / LLM-specific
  { tag: 'LLM', rx: /\b(llm|llms|large language models?|transformer|gpt)\b/i },
  { tag: 'RAG', rx: /\b(rag|retrieval-augmented generation|vector database|embeddings?)\b/i },
  { tag: 'LangChain', rx: /\b(langchain|llamaindex)\b/i },
  { tag: 'Fine-tuning', rx: /\b(fine-?tuning|prompt engineering)\b/i },
  { tag: 'AI APIs', rx: /\b(openai api|anthropic api|claude api|gemini api)\b/i },
  { tag: 'AI Agents', rx: /\b(agentic workflows?|ai agents?)\b/i },

  // Classical ML / Stats
  { tag: 'Deep Learning', rx: /\b(deep learning|neural networks?|reinforcement learning|supervised learning|unsupervised learning)\b/i },
  { tag: 'NLP', rx: /\b(nlp|natural language processing)\b/i },
  { tag: 'Computer Vision', rx: /\b(computer vision|slam|perception)\b/i },
  { tag: 'Forecasting', rx: /\b(time series forecasting|regression|classification|clustering)\b/i },

  // Infra / Ops
  { tag: 'MLOps', rx: /\b(mlops|model registry|kubeflow|mlflow|sagemaker|vertex ai|model versioning|distributed training)\b/i },
  { tag: 'CUDA / GPU', rx: /\b(cuda|gpu)\b/i }
];

function extractMlLevel(rawTitle) {
  const t = (rawTitle || '').toLowerCase();
  if (/\b(intern|internship|trainee|apprentice)\b/.test(t)) return 'Intern';
  if (/\b(head of|director|vp|chief)\b/.test(t)) return 'Lead / Manager';
  if (/\b(principal|distinguished|fellow)\b/.test(t)) return 'Principal';
  if (/(?<!technical\s)\bstaff\b/.test(t)) return 'Staff';
  if (/\b(senior|sr\.?)\b/.test(t)) return 'Senior';
  if (/\b(junior|jr\.?|entry|early career|associate)\b/.test(t)) return 'Entry / Junior';
  return 'Mid / Standard';
}

export function extractMlSignals(rawTitle = '', jdText = '') {
  const cleanedJd = (jdText || '').replace(BUZZWORD_STRIP_REGEX, ' ');
  const combined = `${rawTitle} ${cleanedJd}`;
  const matched = [];

  for (const { tag, rx } of ML_AI_KEYWORD_BANK) {
    if (rx.test(combined)) {
      matched.push(tag);
    }
  }
  return matched;
}

/**
 * Classify an ML & AI opportunity using the 3-Tier pipeline.
 * Returns:
 * - { drop: true } if it's a non-tech leak (Marketing, Campaign, Tax, Gov Affairs, etc.)
 * - { category: 'ML_AI', mlTier, canonicalRole, subCategory, roleLevel, stack, matchedSignals, roleConfidence, isPrimaryMl }
 * - null if excluded / not ML & AI
 */
export function classifyMlAiJob(rawTitle, jdText = '', existingCategory = '') {
  const title = (rawTitle || '').trim();
  const titleLower = title.toLowerCase();

  // 0. Drop non-technical leaks that previously matched "ai" substring in "campaign", "taiwan", "affairs", "training"
  if (
    NON_TECH_DROP_REGEX.test(titleLower) &&
    !/\b(machine learning|ml engineer|ai engineer|data scientist|applied scientist)\b/i.test(titleLower)
  ) {
    return { drop: true };
  }

  const matchedSignals = extractMlSignals(title, jdText);
  const roleLevel = extractMlLevel(title);

  // 1. Tier 1: Core ML/AI title itself signals the role (confidence: high)
  for (const t1 of TIER1_PATTERNS) {
    if (t1.regex.test(title)) {
      // Robotics only qualifies if ML/perception/SLAM or JD confirms
      if (t1.role === 'robotics_ml' && !/\b(perception|slam|ml|ai)\b/i.test(title) && matchedSignals.length === 0) {
        continue;
      }
      return {
        category: 'ML_AI',
        isPrimaryMl: true,
        mlTier: 'Tier 1',
        canonicalRole: t1.role,
        subCategory: t1.label,
        roleLevel,
        stack: matchedSignals,
        matchedSignals,
        roleConfidence: 'high'
      };
    }
  }

  // 2. Tier 3: Explicitly excluded (Data Analyst, BI, Reporting, BA, DBA) unless title itself has AI/ML
  if (TIER3_EXCLUDE_REGEX.test(title)) {
    const hasExplicitTitleAi = /\b(ai|ml|machine learning|llm|deep learning)\b/i.test(title);
    if (hasExplicitTitleAi && matchedSignals.length >= 2) {
      return {
        category: 'ML_AI',
        isPrimaryMl: true,
        mlTier: 'Tier 3 (Title + JD Confirmed)',
        canonicalRole: 'ml_analyst',
        subCategory: 'ML / Data Scientist',
        roleLevel,
        stack: matchedSignals,
        matchedSignals,
        roleConfidence: 'medium'
      };
    }
    return { drop: existingCategory === 'DATA' };
  }

  // 3. Tier 2: Borderline titles -> ML/AI if JD (or title stack) confirms
  for (const t2 of TIER2_PATTERNS) {
    if (t2.regex.test(title)) {
      // Data Scientist without JD body (existing snapshot) stays if title has explicit AI/ML, otherwise needs >= 1 hit
      const hasExplicitTitleAi = /\b(ai|ml|machine learning|llm|deep learning)\b/i.test(title);
      if (matchedSignals.length >= t2.minHits || (t2.role === 'data_scientist' && (!jdText || hasExplicitTitleAi))) {
        return {
          category: 'ML_AI',
          isPrimaryMl: t2.role === 'data_scientist' || t2.role === 'qa_ml',
          mlTier: 'Tier 2',
          canonicalRole: t2.role,
          subCategory: t2.label,
          roleLevel,
          stack: matchedSignals,
          matchedSignals,
          roleConfidence: 'medium'
        };
      }
      return existingCategory === 'DATA' ? { drop: true } : null;
    }
  }

  // 4. Other tech/product titles: require >= 2 ML/AI keyword hits in JD body AND must be an engineering/product role
  const isTechOrProductTitle = /\b(engineer|developer|programmer|architect|scientist|product manager|researcher|devops|sre|platform|backend|frontend|full\s*stack)\b/i.test(title);
  if (jdText && isTechOrProductTitle && matchedSignals.length >= 2) {
    return {
      category: 'ML_AI',
      isPrimaryMl: false,
      mlTier: 'Adjacent',
      canonicalRole: 'ml_adjacent',
      subCategory: 'ML-Adjacent Role',
      roleLevel,
      stack: matchedSignals,
      matchedSignals,
      roleConfidence: 'medium-low'
    };
  }

  // Drop remaining junk previously in DATA (like plain "Analyst", "AI Filmmaking Intern", etc.)
  if (existingCategory === 'DATA') {
    return { drop: true };
  }

  return null;
}
