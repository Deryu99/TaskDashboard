/* TaskDashboard – local site for projects and uni courses. Vanilla JS.
   Each module lives under its own path (/pits/, /ml1/); inside it, views use hash routing (#/docs/...).
   API and raw links are relative ("api/...", "raw/..."), so they always hit the current module. */
"use strict";

const $app = document.getElementById("app");
const MID = decodeURIComponent(location.pathname.split("/")[1] || "");
let MODULES = [];   // from /api/modules
let MOD = null;     // the current module ({id, name, type, ...}); null on the start page
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const pct = (x, d = 1) => (x == null ? "–" : (x * 100).toFixed(d) + " %");
const bytes = (n) => n == null ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB";
const ago = (t) => { const s = Date.now() / 1000 - t; if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; if (s < 86400 * 30) return Math.round(s / 86400) + " d ago"; return new Date(t * 1000).toISOString().slice(0, 10); };
const enc = encodeURIComponent;
const cache = {};

async function api(name, params = {}, { fresh = false } = {}) {
  const qs = new URLSearchParams(params).toString();
  const key = name + "?" + qs;
  if (!fresh && cache[key]) return cache[key];
  const r = await fetch("api/" + key);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (["docs", "overview", "runs", "pairing", "datasets", "course"].includes(name)) cache[key] = j;
  return j;
}

/* ---------- small UI helpers ---------- */
function cloneBadge(ct) {
  if (!ct) return '<span class="badge">–</span>';
  const cls = ct === "Not clones" ? "b-NC" : "b-" + ct;
  return `<span class="badge ${cls}">${esc(ct)}</span>`;
}
const REL_SHORT = {
  "Functionally Equivalent": "Equivalent", "Functionally Related": "Related",
  "Left function has added functionality": "Left adds", "Right function has added functionality": "Right adds",
  "Similar code structure but different functionalities": "Different",
};
const relBadge = (r) => r ? `<span class="badge" title="${esc(r)}">${esc(REL_SHORT[r] || r)}</span>` : '<span class="muted">–</span>';
const CT_COLOR = { T1: "var(--t1)", T2: "var(--t2)", T3: "var(--t3)", T4: "var(--t4)", "Not clones": "var(--nc)" };

function bars(obj, { order, onClick, color } = {}) {
  let entries = Object.entries(obj || {});
  if (order) entries.sort((a, b) => (order.indexOf(a[0]) + 99 * (order.indexOf(a[0]) < 0)) - (order.indexOf(b[0]) + 99 * (order.indexOf(b[0]) < 0)));
  else entries.sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  return `<div class="bars">${entries.map(([k, v]) => `
    <div class="bar ${onClick ? "click" : ""}" ${onClick ? `data-v="${esc(k)}"` : ""}>
      <span class="lbl" title="${esc(k)}">${esc(REL_SHORT[k] || k)}</span>
      <span class="track"><span class="fill" style="width:${(v / max) * 100}%;background:${(color && color(k)) || CT_COLOR[k] || "var(--accent)"}"></span></span>
      <span class="num muted">${fmt(v)}</span></div>`).join("")}</div>`;
}

function mdLinkTarget(href, base) {
  if (!href || /^(https?:|mailto:|#)/.test(href)) return null;
  let [p, anchor] = href.split("#");
  const parts = (base ? base.split("/").slice(0, -1) : []);
  for (const seg of p.split("/")) {
    if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg);
  }
  const path = parts.join("/");
  return { path, anchor };
}

/* Math ($…$, $$…$$, \(…\), \[…\]) for course notes. The formulas are swapped for placeholders before
   Markdown parsing, so marked cannot turn "_" into italics or eat backslashes, then rendered with KaTeX. */
const MATH_RX = /(```[\s\S]*?```|`[^`\n]+`)|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?![\w$])/g;
function protectMath(text) {
  const store = [];
  const out = text.replace(MATH_RX, (m, code, dbl, brk, par, single) => {
    if (code) return code;
    const display = dbl != null || brk != null;
    store.push({ tex: dbl ?? brk ?? par ?? single, display, src: m });
    return `MATHPH${store.length - 1}END`;
  });
  return { out, store };
}
function restoreMath(html, store) {
  let res = html.replace(/MATHPH(\d+)END/g, (_, i) => {
    const s = store[+i];
    if (!s) return "";
    if (!window.katex) return esc(s.src);
    try {
      const rendered = katex.renderToString(s.tex, { displayMode: s.display, throwOnError: false });
      if (s.display) {
        return `<div class="katex-display-wrap" data-tex="${esc(s.tex)}">${rendered}<button type="button" class="copy-formula-btn" title="Copy LaTeX formula" aria-label="Copy formula">Copy</button></div>`;
      }
      return `<span class="katex-inline-wrap" data-tex="${esc(s.tex)}" title="LaTeX: ${esc(s.tex)}">${rendered}</span>`;
    } catch (e) {
      return esc(s.src);
    }
  });
  return res.replace(/<p>\s*(<div class="katex-display-wrap"[\s\S]*?<\/div>)\s*<\/p>/g, "$1");
}

/* Interactive ML & Math Glossary dictionary */
const GLOSSARY = {
  "intractable": {
    title: "Intractable Problem / Sum",
    category: "Computational Math",
    short: "A mathematical problem or calculation that cannot be solved directly in closed form or computed in reasonable time.",
    formula: "\\ln p(x) = \\ln \\left( \\sum_{k=1}^K \\pi_k \\mathcal{N}(x \\mid \\mu_k, \\Sigma_k) \\right)",
    detail: "In Gaussian Mixture Models (Topic 5), the log-likelihood puts a sum over components inside the natural logarithm. Unlike a product, the logarithm of a sum cannot be broken apart into separate terms, making direct analytical differentiation mathematically impossible. The Expectation-Maximization (EM) algorithm solves this iteratively.",
    slug: "intractable"
  },
  "lagrange": {
    title: "Lagrange Multipliers",
    category: "Optimization",
    short: "A method to find the maximum or minimum of a function subject to equality constraints (such as forcing a direction vector to maintain unit length).",
    formula: "\\mathcal{L}(u, \\lambda) = u^\\top S u - \\lambda (u^\\top u - 1) \\implies S u = \\lambda u",
    detail: "Without constraints, maximizing projected variance would send the vector length to infinity. The constraint u^T u = 1 keeps u on a unit sphere. Geometrically, the optimum occurs where the objective function contour touches the constraint boundary, meaning their gradient vectors point in the exact same direction: ∇f = λ ∇g.",
    slug: "lagrange-multipliers"
  },
  "kkt-conditions": {
    title: "KKT Conditions (Karush-Kuhn-Tucker)",
    category: "Optimization",
    short: "A generalization of Lagrange multipliers for inequality constraints (g_i(x) ≤ 0) that identifies which constraints are active.",
    formula: "\\alpha_i \\big[ y_i(w^\\top x_i + b) - 1 \\big] = 0, \\quad \\alpha_i \\ge 0",
    detail: "The key equation is complementary slackness: either a data point pushes right up against the margin boundary and has positive pressure α_i > 0 (a Support Vector!), or it sits safely inside and its multiplier is zero (α_i = 0), contributing nothing to the decision boundary.",
    slug: "kkt-conditions"
  },
  "loss-function": {
    title: "Loss Function & Cost",
    category: "Core ML",
    short: "A penalty rule L(y, ŷ) measuring how bad a single prediction ŷ is compared to the true label y.",
    formula: "L_{0-1}(y, \\hat{y}) = \\begin{cases} 0 & \\text{if } y = \\hat{y} \\\\ 1 & \\text{if } y \\ne \\hat{y} \\end{cases}",
    detail: "In classification, the standard choice is 0-1 loss (0 penalty if correct, 1 penalty if wrong). In regression, it is squared loss (y - ŷ)^2. The goal of machine learning is to find model parameters that minimize the expected loss (Risk) over all future data points.",
    slug: "loss-functions"
  },
  "risk": {
    title: "Risk & Expected Loss",
    category: "Bayes Decision Theory",
    short: "The overall expected penalty of a decision rule across all possible data points and ground-truth classes.",
    formula: "R(\\alpha_i \\mid x) = \\sum_{j=1}^K \\lambda_{ij} P(\\omega_j \\mid x)",
    detail: "Under symmetric 0-1 loss (λ_ii = 0, λ_ij = 1), minimizing conditional risk is mathematically identical to choosing whichever class has the highest posterior probability P(ω_k | x) (Maximum A Posteriori).",
    slug: "risk-expected-loss"
  },
  "bayes-error": {
    title: "Bayes Error (Irreducible Error)",
    category: "Bayes Decision Theory",
    short: "The absolute lowest error rate achievable by any possible classifier on the true data distributions.",
    formula: "P(\\text{Error}) = \\int \\min\\big(P(\\omega_1 \\mid x), P(\\omega_2 \\mid x)\\big) p(x)\\,dx",
    detail: "The Bayes error is called 'irreducible' because it arises from natural overlap between class distributions (e.g. both sick and healthy patients can have 37.0°C body temperature). No machine learning model—regardless of complexity or training data—can ever achieve an error rate lower than the Bayes error on those features.",
    slug: "bayes-error"
  },
  "convex-function": {
    title: "Convex Function & Optimization",
    category: "Optimization",
    short: "A bowl-shaped function where any line segment connecting two points on the graph lies on or above the curve.",
    formula: "f(\\alpha x + (1-\\alpha) y) \\le \\alpha f(x) + (1-\\alpha) f(y), \\quad \\alpha \\in [0, 1]",
    detail: "In convex optimization (such as SVM or Ridge regression), every local minimum is guaranteed to be a global minimum. There are no deceptive dips or saddle points. In contrast, non-convex objectives (like K-Means) can get trapped in bad local minima.",
    slug: "convex-concave"
  },
  "concave-function": {
    title: "Concave Function",
    category: "Optimization",
    short: "An upside-down bowl function. Every local maximum is guaranteed to be a global maximum.",
    formula: "\\ln(\\mathbb{E}[X]) \\ge \\mathbb{E}[\\ln X] \\quad \\text{(Jensen's inequality)}",
    detail: "The natural logarithm ln(x) is strictly concave. This property is used in Jensen's inequality to establish the Evidence Lower Bound (ELBO) in the Expectation-Maximization (EM) algorithm.",
    slug: "convex-concave"
  },
  "norm": {
    title: "Vector Norm (||w||)",
    category: "Linear Algebra",
    short: "A function that measures the geometric length, magnitude, or size of a vector.",
    formula: "\\|w\\|_2 = \\sqrt{w_1^2 + w_2^2 + \\dots + w_d^2} = \\sqrt{w^\\top w}",
    detail: "The Euclidean L2 norm is ||w||_2. In SVM, the geometric margin is M = 1/||w||, so maximizing margin is equivalent to minimizing ||w||^2. In Ridge regression, ||w||_2^2 shrinks weights. In Lasso, the L1 norm ||w||_1 = ∑|w_i| forces coefficients to become exactly zero (sparsity).",
    slug: "vector-norms"
  },
  "invertible-matrix": {
    title: "Invertible Matrix (Non-Singular)",
    category: "Linear Algebra",
    short: "A square matrix A that has an inverse A^-1 such that A A^-1 = I.",
    formula: "A A^{-1} = A^{-1} A = I \\iff \\det(A) \\ne 0",
    detail: "A matrix is invertible if and only if its determinant is non-zero and its columns are linearly independent (full rank). In Ordinary Least Squares regression, computing the optimal weights requires inverting X^T X.",
    slug: "invertible-singular"
  },
  "singular-matrix": {
    title: "Singular Matrix (Non-Invertible)",
    category: "Linear Algebra",
    short: "A square matrix that has no inverse because its determinant is zero (det(A) = 0).",
    formula: "\\det(A) = 0 \\implies A^{-1} \\text{ does not exist}",
    detail: "A matrix becomes singular when its columns are linearly dependent (e.g. redundant features) or when there are more features than data points (d > N). Ridge regression fixes singularity by adding λI to X^T X, making it strictly positive definite and invertible.",
    slug: "invertible-singular"
  },
  "eigenvalues-eigenvectors": {
    title: "Eigenvalues & Eigenvectors",
    category: "Linear Algebra",
    short: "Special vectors whose direction does not change when multiplied by a matrix—they are only stretched by a scalar λ.",
    formula: "S u = \\lambda u \\quad (u \\ne 0)",
    detail: "In PCA, the eigenvectors of the covariance matrix S point along the principal axes of maximum variance, and their corresponding eigenvalues λ equal the amount of variance captured along those axes.",
    slug: "eigenvalues-eigenvectors"
  },
  "covariance-matrix": {
    title: "Covariance Matrix (Σ, S)",
    category: "Probability & Statistics",
    short: "A symmetric matrix where diagonal entries are feature variances and off-diagonal entries measure how features vary together.",
    formula: "S = \\frac{1}{N} \\sum_{i=1}^N (x_i - \\bar{x})(x_i - \\bar{x})^\\top",
    detail: "If two classes share the same covariance matrix, their Bayes decision boundary is a straight line. If they have different covariances, the quadratic terms do not cancel, producing a curved (quadratic) boundary.",
    slug: "covariance-matrix"
  },
  "likelihood-ratio": {
    title: "Likelihood Ratio",
    category: "Bayes Decision Theory",
    short: "The ratio p(x | ω_1) / p(x | ω_2) comparing how typical observation x is under class 1 versus class 2.",
    formula: "\\frac{p(x \\mid \\omega_1)}{p(x \\mid \\omega_2)} > \\frac{P(\\omega_2)}{P(\\omega_1)} \\cdot \\frac{\\lambda_{12} - \\lambda_{22}}{\\lambda_{21} - \\lambda_{11}}",
    detail: "When priors and costs are equal, you predict class 1 if this ratio exceeds 1. Taking the natural log turns products into sums, often yielding a linear decision boundary a^T x + b > 0.",
    slug: "likelihood-ratio"
  },
  "unbiased-estimator": {
    title: "Unbiased Estimator & Bessel's Correction",
    category: "Parameter Estimation",
    short: "An estimator whose average (expected value) over all possible datasets equals the true ground-truth parameter.",
    formula: "s^2 = \\frac{1}{N-1} \\sum_{i=1}^N (x_i - \\bar{x})^2, \\quad \\mathbb{E}[s^2] = \\sigma^2",
    detail: "The sample mean is unbiased: E[x̄] = μ. However, dividing sample variance by N is biased because differences are measured from the estimated mean rather than the true mean: E[s^2] = ((N-1)/N) σ^2. Dividing by N-1 (Bessel's correction) restores unbiasedness.",
    slug: "unbiased-estimators"
  },
  "hyperplane": {
    title: "Hyperplane & Normal Vector (w)",
    category: "Linear Classifiers",
    short: "A flat boundary separating a space into two sides. In 2D it is a line; in 3D it is a plane; in d-dimensions it is a hyperplane.",
    formula: "w^\\top x + b = 0",
    detail: "The weight vector w is perpendicular (normal) to the boundary. The scalar b controls how far the boundary is offset from the coordinate origin. Any point's signed distance to the hyperplane is (w^T x + b) / ||w||.",
    slug: "hyperplanes"
  },
  "margin": {
    title: "Geometric Margin in SVM",
    category: "Linear Classifiers",
    short: "The shortest physical distance from the decision boundary to the closest training data points.",
    formula: "M = \\frac{1}{\\|w\\|_2}, \\quad \\text{Street width} = \\frac{2}{\\|w\\|_2}",
    detail: "In hard-margin SVM, data points must satisfy y_i(w^T x_i + b) ≥ 1. The geometric margin is M = 1/||w||. Maximizing this safety buffer is equivalent to minimizing (1/2) ||w||^2.",
    slug: "margin"
  },
  "sparsity": {
    title: "Sparsity & L1 Regularization",
    category: "Regression",
    short: "A model property where many feature weights are driven to exactly zero, effectively performing automatic feature selection.",
    formula: "\\min_w \\|y - X w\\|^2 + \\lambda \\sum_{j=1}^d |w_j|",
    detail: "Lasso (L1 penalty) produces sparse weight vectors because its diamond-shaped constraint region has sharp corners along the coordinate axes, causing the elliptical loss contours to touch where coefficients are zero.",
    slug: "sparsity-lasso"
  },
  "condition-number": {
    title: "Condition Number & Collinearity",
    category: "Linear Algebra & Regression",
    short: "A ratio measuring how sensitive matrix inversion is to small numerical variations or noise in the data.",
    formula: "\\kappa(X^\\top X) = \\frac{\\lambda_{\\max}(X^\\top X)}{\\lambda_{\\min}(X^\\top X)}",
    detail: "If features are highly correlated (collinear), the smallest eigenvalue approaches zero, causing the condition number to blow up. This makes Ordinary Least Squares weights explode. Ridge regression adds λI, lifting the smallest eigenvalue and stabilizing inversion.",
    slug: "condition-number"
  },
  "expectation-maximization": {
    title: "Expectation-Maximization (EM)",
    category: "Clustering & Latent Variables",
    short: "An iterative algorithm to find maximum likelihood estimates when some variables (like cluster identities) are hidden (latent).",
    formula: "\\gamma_{nk} = \\frac{\\pi_k \\mathcal{N}(x_n \\mid \\mu_k, \\Sigma_k)}{\\sum_j \\pi_j \\mathcal{N}(x_n \\mid \\mu_j, \\Sigma_j)}",
    detail: "In the E-step, compute the soft responsibility γ_nk that cluster k generated point n. In the M-step, update parameters (centers μ_k, covariances Σ_k, priors π_k) using these responsibilities as weights. Repeat until convergence.",
    slug: "expectation-maximization"
  },
  "fisher-criterion": {
    title: "Fisher Criterion & Scatter Matrices",
    category: "Linear Classifiers",
    short: "A criterion maximizing the ratio of between-class scatter to within-class scatter after 1D projection.",
    formula: "J(w) = \\frac{w^\\top S_B w}{w^\\top S_W w} \\implies w^* \\propto S_W^{-1}(m_2 - m_1)",
    detail: "Between-class scatter S_B measures separation between class centers. Within-class scatter S_W measures variance within each class. Maximizing J(w) yields w ∝ S_W^-1 (m_2 - m_1), which rotates the projection line away from internal noise.",
    slug: "fisher-lda"
  },
  "residual-sum-of-squares": {
    title: "Residual Sum of Squares (RSS)",
    category: "Regression",
    short: "The sum of squared differences between actual targets y_i and model predictions ŷ_i.",
    formula: "\\text{RSS}(w) = \\sum_{i=1}^N (y_i - w^\\top x_i)^2 = \\|y - X w\\|^2",
    detail: "In matrix notation, RSS(w) = ||y - X w||^2. It is the fundamental loss function of Ordinary Least Squares (OLS) regression.",
    slug: "residual-sum-of-squares"
  },
  "normal-equations": {
    title: "Normal Equations",
    category: "Regression",
    short: "The system of linear equations X^T X w = X^T y that minimizes the squared error in linear regression.",
    formula: "X^\\top X w = X^\\top y \\implies \\hat{w} = (X^\\top X)^{-1} X^\\top y",
    detail: "Obtained by setting the gradient of the RSS loss to zero: ∇_w ||X w - y||^2 = 2 X^T X w - 2 X^T y = 0. If X^T X is invertible, solving this gives the exact OLS weight vector.",
    slug: "normal-equations"
  },
  "quadratic-programming": {
    title: "Quadratic Programming (QP)",
    category: "Optimization",
    short: "The mathematical optimization of a quadratic objective function subject to linear equality and inequality constraints.",
    formula: "\\min_x \\frac{1}{2} x^\\top Q x + c^\\top x \\quad \\text{s.t.} \\quad A x \\le b, \\; E x = d",
    detail: "The SVM dual optimization problem is a convex Quadratic Program. Box-constrained linear regression is also a QP. Because the quadratic matrix is positive semi-definite, standard solvers find the global optimum efficiently.",
    slug: "quadratic-programming"
  },
  "gaussian-mixture-model": {
    title: "Gaussian Mixture Model (GMM)",
    category: "Clustering & Density Estimation",
    short: "A probabilistic model that represents complex data as a weighted sum of several bell-shaped Gaussian distributions.",
    formula: "p(x) = \\sum_{k=1}^K \\pi_k \\mathcal{N}(x \\mid \\mu_k, \\Sigma_k), \\quad \\sum_{k=1}^K \\pi_k = 1",
    detail: "Each Gaussian component k has its own prior π_k, center μ_k, and covariance matrix Σ_k. Unlike hard K-Means, GMM provides soft probabilities of cluster membership.",
    slug: "gaussian-mixtures"
  },
  "mle-estimation": {
    title: "Maximum Likelihood Estimation (MLE)",
    category: "Parameter Estimation",
    short: "A method that chooses parameter values that make the observed training data as probable as possible.",
    formula: "\\hat{\\theta}_{\\text{MLE}} = \\arg\\max_\\theta \\sum_{i=1}^N \\ln p(x_i \\mid \\theta)",
    detail: "Assumes zero prior beliefs about the parameters. Solved using the 4-step recipe: Likelihood product → Log-likelihood sum → Derivative = 0 → Solve for θ.",
    slug: "mle-map"
  },
  "map-estimation": {
    title: "Maximum A Posteriori (MAP)",
    category: "Parameter Estimation",
    short: "A method that estimates parameters by balancing observed data likelihood against a prior belief p(θ).",
    formula: "\\hat{\\theta}_{\\text{MAP}} = \\arg\\max_\\theta \\left[ \\sum_{i=1}^N \\ln p(x_i \\mid \\theta) + \\ln p(\\theta) \\right]",
    detail: "MAP equals MLE plus a log-prior term. The prior acts as regularizer or virtual observations, preventing extreme conclusions when sample size N is small.",
    slug: "mle-map"
  },
  "prior-probability": {
    title: "Prior Probability P(ω)",
    category: "Probability & Bayes",
    short: "The baseline probability of a class or hypothesis before observing any data or evidence.",
    formula: "P(\\omega_k) \\in [0, 1], \\quad \\sum_{k=1}^K P(\\omega_k) = 1",
    detail: "In email spam filtering, if 20% of all incoming emails are spam, the prior is P(Spam) = 0.20. In Bayes decision theory, higher priors raise the decision threshold for competing classes.",
    slug: "prior-posterior"
  },
  "posterior-probability": {
    title: "Posterior Probability P(ω | x)",
    category: "Probability & Bayes",
    short: "The updated probability of a class after observing evidence x, calculated using Bayes' rule.",
    formula: "P(\\omega_k \\mid x) = \\frac{p(x \\mid \\omega_k) P(\\omega_k)}{p(x)}",
    detail: "Combines prior knowledge and observed likelihood. The Bayes optimal classifier always chooses whichever class has the highest posterior probability.",
    slug: "prior-posterior"
  },
  "k-means": {
    title: "K-Means Clustering",
    category: "Clustering",
    short: "An iterative hard-clustering algorithm that partitions data into K clusters by minimizing the sum of squared distances to cluster centroids.",
    formula: "J = \\sum_{n=1}^N \\sum_{k=1}^K r_{nk} \\|x_n - \\mu_k\\|^2",
    detail: "K-Means alternates between assignment (assign each point to the closest centroid) and update (move centroid to the mean of its assigned points). Because the objective is non-convex, it converges to a local minimum that depends on initialization.",
    slug: "k-means"
  }
};

const GLOSSARY_PHRASES = [
  { phrase: "Karush-Kuhn-Tucker", key: "kkt-conditions" },
  { phrase: "KKT conditions", key: "kkt-conditions" },
  { phrase: "KKT condition", key: "kkt-conditions" },
  { phrase: "complementary slackness", key: "kkt-conditions" },
  { phrase: "Expectation-Maximization", key: "expectation-maximization" },
  { phrase: "EM algorithm", key: "expectation-maximization" },
  { phrase: "Residual Sum of Squares", key: "residual-sum-of-squares" },
  { phrase: "Ordinary Least Squares", key: "residual-sum-of-squares" },
  { phrase: "Lagrange multipliers", key: "lagrange" },
  { phrase: "Lagrange multiplier", key: "lagrange" },
  { phrase: "Gaussian Mixture Model", key: "gaussian-mixture-model" },
  { phrase: "Gaussian Mixture Models", key: "gaussian-mixture-model" },
  { phrase: "Gaussian mixtures", key: "gaussian-mixture-model" },
  { phrase: "Maximum Likelihood Estimation", key: "mle-estimation" },
  { phrase: "Maximum Likelihood", key: "mle-estimation" },
  { phrase: "Maximum A Posteriori", key: "map-estimation" },
  { phrase: "within-class scatter", key: "fisher-criterion" },
  { phrase: "between-class scatter", key: "fisher-criterion" },
  { phrase: "Fisher's LDA", key: "fisher-criterion" },
  { phrase: "Fisher criterion", key: "fisher-criterion" },
  { phrase: "Fisher discriminant", key: "fisher-criterion" },
  { phrase: "Bessel's correction", key: "unbiased-estimator" },
  { phrase: "unbiased estimator", key: "unbiased-estimator" },
  { phrase: "unbiased estimators", key: "unbiased-estimator" },
  { phrase: "irreducible error", key: "bayes-error" },
  { phrase: "Bayes error", key: "bayes-error" },
  { phrase: "geometric margin", key: "margin" },
  { phrase: "support vectors", key: "margin" },
  { phrase: "support vector", key: "margin" },
  { phrase: "condition number", key: "condition-number" },
  { phrase: "multicollinearity", key: "condition-number" },
  { phrase: "ill-conditioned", key: "condition-number" },
  { phrase: "quadratic programming", key: "quadratic-programming" },
  { phrase: "quadratic program", key: "quadratic-programming" },
  { phrase: "likelihood ratio", key: "likelihood-ratio" },
  { phrase: "likelihood ratios", key: "likelihood-ratio" },
  { phrase: "posterior probability", key: "posterior-probability" },
  { phrase: "prior probability", key: "prior-probability" },
  { phrase: "loss function", key: "loss-function" },
  { phrase: "loss functions", key: "loss-function" },
  { phrase: "0-1 loss", key: "loss-function" },
  { phrase: "convex optimization", key: "convex-function" },
  { phrase: "convex functions", key: "convex-function" },
  { phrase: "convex function", key: "convex-function" },
  { phrase: "concave functions", key: "concave-function" },
  { phrase: "concave function", key: "concave-function" },
  { phrase: "covariance matrix", key: "covariance-matrix" },
  { phrase: "sample covariance", key: "covariance-matrix" },
  { phrase: "Normal Equations", key: "normal-equations" },
  { phrase: "normal equations", key: "normal-equations" },
  { phrase: "invertible matrix", key: "invertible-matrix" },
  { phrase: "matrix inversion", key: "invertible-matrix" },
  { phrase: "singular matrix", key: "singular-matrix" },
  { phrase: "intractable sum", key: "intractable" },
  { phrase: "intractable", key: "intractable" },
  { phrase: "sparse weights", key: "sparsity" },
  { phrase: "sparsity", key: "sparsity" },
  { phrase: "Euclidean norm", key: "norm" },
  { phrase: "vector norm", key: "norm" },
  { phrase: "L2-norm", key: "norm" },
  { phrase: "L1-norm", key: "norm" },
  { phrase: "eigenvalues", key: "eigenvalues-eigenvectors" },
  { phrase: "eigenvalue", key: "eigenvalues-eigenvectors" },
  { phrase: "eigenvectors", key: "eigenvalues-eigenvectors" },
  { phrase: "eigenvector", key: "eigenvalues-eigenvectors" },
  { phrase: "Lagrangian", key: "lagrange" },
  { phrase: "linear classifiers", key: "hyperplane" },
  { phrase: "linear classifier", key: "hyperplane" },
  { phrase: "hyperplanes", key: "hyperplane" },
  { phrase: "hyperplane", key: "hyperplane" },
  { phrase: "normal vector", key: "hyperplane" },
  { phrase: "non-convex", key: "convex-function" },
  { phrase: "convexity", key: "convex-function" },
  { phrase: "invertible", key: "invertible-matrix" },
  { phrase: "singular", key: "singular-matrix" },
  { phrase: "unbiased", key: "unbiased-estimator" },
  { phrase: "K-means", key: "k-means" },
  { phrase: "K-Means", key: "k-means" },
  { phrase: "centroids", key: "k-means" },
  { phrase: "centroid", key: "k-means" }
];

function autoLinkGlossary(root) {
  const BLOCKS = root.querySelectorAll("p, li, td, th, blockquote");
  BLOCKS.forEach((block) => {
    const textNodes = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        let p = node.parentElement;
        while (p && p !== block) {
          const tag = p.tagName.toLowerCase();
          if (tag === "a" || tag === "code" || tag === "pre" || tag === "button" ||
              p.classList.contains("katex") || p.classList.contains("term-lookup") ||
              p.classList.contains("copy-formula-btn")) {
            return NodeFilter.FILTER_REJECT;
          }
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    const matchedKeysInBlock = new Set();
    for (const tn of textNodes) {
      if (!tn.parentElement) continue;
      let text = tn.nodeValue;
      if (!text || text.trim().length < 3) continue;

      for (const item of GLOSSARY_PHRASES) {
        if (matchedKeysInBlock.has(item.key)) continue;
        const escPhrase = item.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const rx = new RegExp(`\\b(${escPhrase})\\b`, "i");
        const match = rx.exec(text);
        if (match) {
          matchedKeysInBlock.add(item.key);
          const before = text.slice(0, match.index);
          const matchedText = match[0];
          const after = text.slice(match.index + matchedText.length);

          const termBtn = document.createElement("button");
          termBtn.type = "button";
          termBtn.className = "term-lookup";
          termBtn.dataset.term = item.key;
          termBtn.setAttribute("role", "button");
          const tInfo = GLOSSARY[item.key];
          termBtn.title = tInfo ? `Look up: ${tInfo.title}` : `Look up term`;
          termBtn.textContent = matchedText;

          const frag = document.createDocumentFragment();
          if (before) frag.appendChild(document.createTextNode(before));
          frag.appendChild(termBtn);
          if (after) frag.appendChild(document.createTextNode(after));

          tn.parentNode.replaceChild(frag, tn);
          break;
        }
      }
    }
  });
}

let activePopoverAnchor = null;

function hideGlossaryPopover() {
  const p = document.getElementById("activeGlossaryPopover");
  if (p) p.remove();
  activePopoverAnchor = null;
}

function showGlossaryPopover(termKey, anchorEl) {
  if (activePopoverAnchor === anchorEl) {
    hideGlossaryPopover();
    return;
  }
  hideGlossaryPopover();

  const term = GLOSSARY[termKey];
  if (!term) return;

  activePopoverAnchor = anchorEl;
  const popover = document.createElement("div");
  popover.className = "glossary-popover";
  popover.id = "activeGlossaryPopover";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-modal", "false");
  popover.setAttribute("aria-label", term.title);

  let formulaHtml = "";
  if (term.formula) {
    let rendered = term.formula;
    if (window.katex) {
      try {
        rendered = katex.renderToString(term.formula, { displayMode: true, throwOnError: false });
      } catch (e) {
        rendered = esc(term.formula);
      }
    }
    formulaHtml = `<div class="glossary-formula">${rendered}</div>`;
  }

  popover.innerHTML = `
    <div class="glossary-popover-header">
      <div class="glossary-popover-title-row">
        <span class="glossary-badge">${esc(term.category)}</span>
        <h3 class="glossary-popover-title">${esc(term.title)}</h3>
      </div>
      <button type="button" class="glossary-close-btn" aria-label="Close dialog">✕</button>
    </div>
    <div class="glossary-popover-body">
      <p class="glossary-short"><strong>Intuition:</strong> ${esc(term.short)}</p>
      ${formulaHtml}
      <p class="glossary-detail">${esc(term.detail)}</p>
    </div>
    <div class="glossary-popover-footer">
      <a href="#/docs/notes/glossary.md?a=${esc(term.slug)}" class="glossary-more-link">
        Open Full Definition in Glossary <span>→</span>
      </a>
    </div>
  `;

  popover.querySelector(".glossary-close-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    hideGlossaryPopover();
    anchorEl.focus();
  });

  popover.querySelector(".glossary-more-link").addEventListener("click", () => {
    hideGlossaryPopover();
  });

  document.body.appendChild(popover);

  const rect = anchorEl.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();

  let left = rect.left + (rect.width / 2) - (popRect.width / 2);
  if (left < 12) left = 12;
  if (left + popRect.width > window.innerWidth - 12) {
    left = window.innerWidth - popRect.width - 12;
  }

  let top;
  const spaceBelow = window.innerHeight - rect.bottom;
  const spaceAbove = rect.top;
  if (spaceBelow >= popRect.height + 8 || spaceBelow >= spaceAbove) {
    top = rect.bottom + 8;
    if (top + popRect.height > window.innerHeight - 12) {
      top = Math.max(12, window.innerHeight - popRect.height - 12);
    }
  } else {
    top = rect.top - popRect.height - 8;
    if (top < 12) top = 12;
  }

  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".copy-formula-btn");
  if (btn) {
    e.preventDefault();
    e.stopPropagation();
    const wrap = btn.closest(".katex-display-wrap");
    const tex = wrap ? wrap.getAttribute("data-tex") : "";
    if (!tex) return;

    const onCopied = () => {
      const old = btn.textContent;
      btn.textContent = "✓ Copied!";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = old;
        btn.classList.remove("copied");
      }, 1500);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(tex).then(onCopied).catch(() => fallbackCopy(tex, onCopied));
    } else {
      fallbackCopy(tex, onCopied);
    }
    return;
  }

  const termBtn = e.target.closest(".term-lookup");
  if (termBtn) {
    e.preventDefault();
    e.stopPropagation();
    showGlossaryPopover(termBtn.dataset.term, termBtn);
    return;
  }

  const popover = document.getElementById("activeGlossaryPopover");
  if (popover && !popover.contains(e.target)) {
    hideGlossaryPopover();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hideGlossaryPopover();
  } else if ((e.key === "Enter" || e.key === " ") && document.activeElement && document.activeElement.classList.contains("term-lookup")) {
    e.preventDefault();
    showGlossaryPopover(document.activeElement.dataset.term, document.activeElement);
  }
});

function fallbackCopy(text, cb) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    document.execCommand("copy");
    if (cb) cb();
  } catch (err) {}
  document.body.removeChild(ta);
}

function renderMarkdown(text, basePath) {
  if (!window.marked) return `<pre>${esc(text)}</pre>`;
  const math = MOD && MOD.type === "course";
  const { out, store } = math ? protectMath(text) : { out: text, store: [] };
  const html = math ? restoreMath(marked.parse(out, { gfm: true }), store) : marked.parse(text, { gfm: true });
  const div = document.createElement("div");
  div.innerHTML = html;
  div.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    if (href.startsWith("term:")) {
      const termKey = href.slice(5).toLowerCase();
      a.removeAttribute("href");
      a.className = "term-lookup";
      a.dataset.term = termKey;
      a.setAttribute("role", "button");
      a.setAttribute("tabindex", "0");
      const tInfo = GLOSSARY[termKey];
      a.setAttribute("title", tInfo ? `Look up: ${tInfo.title}` : `Look up term`);
      return;
    }
    if (/^https?:/.test(href)) { a.target = "_blank"; a.rel = "noopener"; return; }
    if (href.startsWith("#")) { a.dataset.anchor = href.slice(1); a.removeAttribute("href"); a.style.cursor = "pointer"; a.style.color = "var(--accent)"; return; }
    const t = mdLinkTarget(href, basePath);
    if (!t) return;
    const isMd = t.path.toLowerCase().endsWith(".md");
    const hasExt = /\.[a-z0-9]+$/i.test(t.path.split("/").pop());
    a.setAttribute("href", isMd ? `#/docs/${t.path}${t.anchor ? "?a=" + enc(t.anchor) : ""}` : `#/files/${t.path}`);
    if (!hasExt) a.setAttribute("href", `#/files/${t.path.replace(/\/$/, "")}`);
    if (math && /\.pdf$/i.test(t.path)) a.setAttribute("href", `#/materials/${t.path}${/^page=\d+$/.test(t.anchor || "") ? "?" + t.anchor : ""}`);
  });
  div.querySelectorAll("img[src]").forEach((img) => {
    const src = img.getAttribute("src");
    if (/^(https?:|data:)/.test(src)) return;
    const t = mdLinkTarget(src, basePath);
    if (t) img.src = "raw/" + t.path;
  });
  div.querySelectorAll("h1,h2,h3,h4").forEach((h) => {
    h.id = h.textContent.trim().toLowerCase().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-");
  });
  div.querySelectorAll("pre code").forEach((c) => {
    if (window.hljs) { try { hljs.highlightElement(c); } catch (e) { /* ignore */ } }
  });
  if (math) {
    autoLinkGlossary(div);
  }
  div.querySelectorAll("p, li").forEach((el) => {
    if (el.querySelector(".task-subpart")) return;
    const html = el.innerHTML.trim();
    const m = html.match(/^\s*(?:<strong>|<b>)?(?:\(([a-zA-Z]{1,3}|\d{1,2})\)|([a-zA-Z]|\d{1,2})\))(?:<\/strong>|<\/b>)?[:.]?\s*([\s\S]*)$/);
    if (m) {
      const label = (m[1] || m[2]).toUpperCase();
      const body = m[3];
      const pm = body.match(/^\s*[\(\[]\s*([0-9]+(?:\.[0-9]+)?\s*P(?:ts|oints?)?)\s*[\)\]][:.]?\s*([\s\S]*)$/i);
      let bodyContent = body;
      if (pm) {
        bodyContent = `<span class="badge b-T2" style="font-weight:700;margin-right:8px;vertical-align:middle">${pm[1]}</span>${pm[2]}`;
      }
      if (el.tagName.toLowerCase() === "p") {
        const sub = document.createElement("div");
        sub.className = "task-subpart";
        sub.innerHTML = `<span class="mc-badge">${label}</span><div class="subpart-body">${bodyContent}</div>`;
        el.replaceWith(sub);
      } else {
        el.className = (el.className ? el.className + " " : "") + "task-subpart";
        el.innerHTML = `<span class="mc-badge">${label}</span><div class="subpart-body">${bodyContent}</div>`;
      }
    }
  });
  return div.innerHTML;
}

function wireAnchors(root) {
  root.querySelectorAll("a[data-anchor]").forEach((a) => a.addEventListener("click", () => {
    const el = document.getElementById(a.dataset.anchor);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
}

function headingTocHtml(h) {
  const clone = h.cloneNode(true);
  clone.querySelectorAll(".copy-formula-btn, .anchor-link").forEach((el) => el.remove());
  return clone.innerHTML;
}

function highlightCode(code, ext) {
  const lang = { ".py": "python", ".json": "json", ".jsonl": "json", ".xml": "xml", ".html": "xml", ".sh": "bash", ".yml": "yaml", ".yaml": "yaml", ".toml": "ini", ".md": "markdown", ".sol": "solidity", ".ipynb": "json" }[ext];
  if (window.hljs && lang && hljs.getLanguage(lang) && code.length < 400000) {
    try { return hljs.highlight(code, { language: lang }).value; } catch (e) { /* fall through */ }
  }
  return esc(code);
}

function withLineNumbers(html) {
  return html.split("\n").map((l, i) => `<span class="ln">${i + 1}</span>${l}`).join("\n");
}

/* Solidity grammar for highlight.js (compact). */
if (window.hljs) {
  hljs.registerLanguage("solidity", (h) => ({
    keywords: {
      keyword: "function modifier event struct enum contract interface library is returns return if else for while do break continue emit require assert revert new delete using memory storage calldata public private internal external view pure payable virtual override constant immutable unchecked try catch mapping",
      type: "address bool string bytes byte int uint uint8 uint16 uint32 uint64 uint128 uint256 int256 bytes4 bytes32",
      literal: "true false wei ether gwei seconds minutes hours days",
      built_in: "msg block tx this super abi keccak256 sha256 ecrecover",
    },
    contains: [h.C_LINE_COMMENT_MODE, h.C_BLOCK_COMMENT_MODE, h.APOS_STRING_MODE, h.QUOTE_STRING_MODE, h.C_NUMBER_MODE,
      { className: "title.function", begin: /\b[a-zA-Z_]\w*(?=\s*\()/ }],
  }));
}

/* ---------- line diff (LCS on trimmed lines) ---------- */
function diffLines(a, b) {
  const A = a.split("\n"), B = b.split("\n");
  const norm = (s) => s.trim().replace(/\s+/g, " ");
  const n = A.length, m = B.length;
  if (n * m > 4_000_000) return A.map((l, i) => ({ l, r: B[i], li: i + 1, ri: i + 1, t: "same" }));
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = norm(A[i]) === norm(B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0; const dels = [], adds = [];
  const flush = () => {
    const k = Math.max(dels.length, adds.length);
    for (let x = 0; x < k; x++) {
      const d = dels[x], ad = adds[x];
      out.push({ l: d?.[0], li: d?.[1], r: ad?.[0], ri: ad?.[1], t: d && ad ? "chg" : d ? "del" : "add" });
    }
    dels.length = 0; adds.length = 0;
  };
  while (i < n && j < m) {
    if (norm(A[i]) === norm(B[j])) { flush(); out.push({ l: A[i], r: B[j], li: i + 1, ri: j + 1, t: "same" }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { dels.push([A[i], i + 1]); i++; }
    else { adds.push([B[j], j + 1]); j++; }
  }
  while (i < n) { dels.push([A[i], i + 1]); i++; }
  while (j < m) { adds.push([B[j], j + 1]); j++; }
  flush();
  return out;
}

function renderDiff(left, right, plain) {
  const rows = plain
    ? Array.from({ length: Math.max(left.split("\n").length, right.split("\n").length) }, (_, k) => ({ l: left.split("\n")[k], r: right.split("\n")[k], li: k + 1, ri: k + 1, t: "same" }))
    : diffLines(left, right);
  const hl = (s) => (s == null ? "" : highlightCode(s, ".sol"));
  return rows.map((r) => {
    const lc = r.l == null ? "gap" : r.t === "del" ? "del" : r.t === "chg" ? "chg" : "";
    const rc = r.r == null ? "gap" : r.t === "add" ? "add" : r.t === "chg" ? "chg" : "";
    return `<div class="c l ${lc}"><span class="n">${r.l == null ? "" : r.li}</span><span>${hl(r.l)}</span></div>` +
           `<div class="c r ${rc}"><span class="n">${r.r == null ? "" : r.ri}</span><span>${hl(r.r)}</span></div>`;
  }).join("");
}

/* ---------- router ---------- */
function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const [pathPart, query = ""] = h.split("?");
  const parts = pathPart.split("/").map(decodeURIComponent);
  return { section: parts[0] || "", rest: parts.slice(1).join("/"), q: Object.fromEntries(new URLSearchParams(query)) };
}
function setNav(section) {
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.r === (section === "pair" ? "data" : section)));
}

/* Views and menu per module type. Add a new type here (and in serve.py MODULE_TYPES). */
const TYPES = {
  project: {
    nav: [["", "Overview"], ["docs", "Docs"], ["data", "Data"], ["experiments", "Experiments"], ["pairing", "Pairing"], ["files", "Files"]],
    views: () => ({ "": viewOverview, docs: viewDocs, files: viewFiles, data: viewData, pair: viewPair,
      experiments: viewExperiments, pairing: viewPairing, search: viewSearch, settings: viewSettings }),
    search: "Search docs…",
  },
  course: {
    nav: [["", "Study plan"], ["practice", "Practice"], ["mock", "Mock Exam"], ["formulas", "Formulas"], ["playground", "Playground"], ["docs", "Notes"], ["materials", "Materials"], ["files", "Files"]],
    views: () => ({ "": viewCourse, practice: viewPractice, mock: viewMockExam, formulas: viewFormulas, playground: viewPlayground, materials: viewMaterials, docs: viewDocs, files: viewFiles, search: viewSearch, settings: viewSettings }),
    search: "Search notes…",
  },
};

function initTheme() {
  const btn = document.getElementById("themeToggle");
  const icon = document.getElementById("themeIcon");
  const label = document.getElementById("themeLabel");

  function getPreferredTheme() {
    const saved = localStorage.getItem("taskdashboard:theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("taskdashboard:theme", theme);
    if (icon) icon.textContent = theme === "light" ? "☀️" : "🌙";
    if (label) label.textContent = theme === "light" ? "Light" : "Dark";
    if (btn) btn.setAttribute("title", `Switch to ${theme === "light" ? "dark" : "light"} theme`);
  }

  const currentTheme = getPreferredTheme();
  applyTheme(currentTheme);

  if (btn) {
    btn.addEventListener("click", () => {
      const now = document.documentElement.getAttribute("data-theme") || getPreferredTheme();
      const next = now === "light" ? "dark" : "light";
      applyTheme(next);
    });
  }

  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      const saved = localStorage.getItem("taskdashboard:theme");
      if (!saved) {
        applyTheme(e.matches ? "dark" : "light");
      }
    });
  }
}

const FONT_SIZES = [85, 92, 100, 110, 120, 135, 150];

function initFontSize() {
  const decBtn = document.getElementById("fontDec");
  const incBtn = document.getElementById("fontInc");
  const resetBtn = document.getElementById("fontReset");

  function getSavedSize() {
    const s = parseInt(localStorage.getItem("taskdashboard:font_size"), 10);
    return isNaN(s) ? 100 : s;
  }

  function applySize(size) {
    const clamped = Math.min(150, Math.max(85, Math.round(size)));
    if (clamped === 100) {
      document.documentElement.style.removeProperty("font-size");
      localStorage.removeItem("taskdashboard:font_size");
    } else {
      document.documentElement.style.fontSize = `${clamped}%`;
      localStorage.setItem("taskdashboard:font_size", clamped);
    }
    if (resetBtn) resetBtn.textContent = `${clamped}%`;
    if (decBtn) decBtn.disabled = clamped <= FONT_SIZES[0];
    if (incBtn) incBtn.disabled = clamped >= FONT_SIZES[FONT_SIZES.length - 1];
  }

  applySize(getSavedSize());

  decBtn?.addEventListener("click", () => {
    const cur = getSavedSize();
    let prev = FONT_SIZES[0];
    for (let i = FONT_SIZES.length - 1; i >= 0; i--) {
      if (FONT_SIZES[i] < cur) {
        prev = FONT_SIZES[i];
        break;
      }
    }
    applySize(prev);
  });

  incBtn?.addEventListener("click", () => {
    const cur = getSavedSize();
    let next = FONT_SIZES[FONT_SIZES.length - 1];
    for (let i = 0; i < FONT_SIZES.length; i++) {
      if (FONT_SIZES[i] > cur) {
        next = FONT_SIZES[i];
        break;
      }
    }
    applySize(next);
  });

  resetBtn?.addEventListener("click", () => {
    applySize(100);
  });
}

const SPACING_LEVELS = ["normal", "compact", "tight"];
const SPACING_LABELS = { normal: "Normal", compact: "Compact", tight: "Tight" };

function initSpacing() {
  const btn = document.getElementById("densityToggle");
  const label = document.getElementById("densityLabel");

  function getPreferredSpacing() {
    const s = localStorage.getItem("taskdashboard:spacing");
    return (s === "compact" || s === "tight") ? s : "normal";
  }

  function applySpacing(sp) {
    if (sp === "normal") {
      document.documentElement.removeAttribute("data-spacing");
      localStorage.removeItem("taskdashboard:spacing");
    } else {
      document.documentElement.setAttribute("data-spacing", sp);
      localStorage.setItem("taskdashboard:spacing", sp);
    }
    if (label) label.textContent = SPACING_LABELS[sp] || "Normal";
    if (btn) {
      btn.classList.toggle("is-active", sp !== "normal");
      const nextIdx = (SPACING_LEVELS.indexOf(sp) + 1) % SPACING_LEVELS.length;
      const nextName = SPACING_LABELS[SPACING_LEVELS[nextIdx]];
      btn.title = `Line spacing: ${SPACING_LABELS[sp]} (click for ${nextName})`;
      btn.setAttribute("aria-label", `Line spacing: ${SPACING_LABELS[sp]}`);
    }
  }

  applySpacing(getPreferredSpacing());

  btn?.addEventListener("click", () => {
    const cur = getPreferredSpacing();
    const nextIdx = (SPACING_LEVELS.indexOf(cur) + 1) % SPACING_LEVELS.length;
    applySpacing(SPACING_LEVELS[nextIdx]);
  });
}

document.addEventListener("click", (e) => {
  const sp = e.target.closest(".task-subpart");
  if (!sp || e.target.closest("a, button, input, .term-lookup, .mc-option")) return;
  sp.classList.toggle("is-active-subpart");
});

function toggleShortcutsModal(open) {
  const modal = document.getElementById("shortcutsModal");
  if (!modal) return;
  const isHidden = modal.style.display === "none";
  const shouldOpen = open !== undefined ? open : isHidden;
  modal.style.display = shouldOpen ? "flex" : "none";
  if (shouldOpen) {
    document.getElementById("shortcutsClose")?.focus();
  }
}

function initKeyboardShortcuts() {
  const toggleBtn = document.getElementById("shortcutsToggle");
  const closeBtn = document.getElementById("shortcutsClose");
  const modal = document.getElementById("shortcutsModal");

  toggleBtn?.addEventListener("click", () => toggleShortcutsModal());
  closeBtn?.addEventListener("click", () => toggleShortcutsModal(false));
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) toggleShortcutsModal(false);
  });

  document.addEventListener("keydown", (e) => {
    const target = e.target;
    const isEditing = target && (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable
    );

    // Escape always works to close modals and drawers
    if (e.key === "Escape") {
      if (modal && modal.style.display !== "none") {
        e.preventDefault();
        toggleShortcutsModal(false);
        return;
      }
      const drawer = document.getElementById("assistantDrawer");
      if (drawer && drawer.classList.contains("open")) {
        e.preventDefault();
        closeAssistantDrawer();
        return;
      }
      hideGlossaryPopover();
      return;
    }

    if (isEditing) return;

    // ? opens shortcuts modal
    if (e.key === "?" || (e.shiftKey && e.key === "/")) {
      e.preventDefault();
      toggleShortcutsModal();
      return;
    }

    // / focuses search (if gq exists)
    if (e.key === "/") {
      const gq = document.getElementById("gq");
      if (gq && !gq.hidden) {
        e.preventDefault();
        gq.focus();
        gq.select();
        return;
      }
    }

    // f toggles PDF width in Materials view
    if (e.key === "f" || e.key === "F") {
      const group = document.getElementById("pdfWidthGroup");
      if (group) {
        e.preventDefault();
        const curMode = getPdfWidthMode();
        applyPdfWidthMode(curMode === "full" ? "fit" : "full");
        return;
      }
    }

    // Practice-specific shortcuts
    const { section } = parseHash();
    if (section === "practice") {
      // j or ArrowRight -> next exercise
      if (e.key === "j" || e.key === "J" || e.key === "ArrowRight") {
        const nextLink = document.querySelector('.pager a[aria-label^="Next"]') || document.querySelector('#actions a[href*="#/practice/"]');
        if (nextLink) {
          e.preventDefault();
          nextLink.click();
          return;
        }
      }

      // k or ArrowLeft -> prev exercise
      if (e.key === "k" || e.key === "K" || e.key === "ArrowLeft") {
        const prevLink = document.querySelector('.pager a[aria-label^="Previous"]');
        if (prevLink) {
          e.preventDefault();
          prevLink.click();
          return;
        }
      }

      // h -> reveal next hint
      if (e.key === "h" || e.key === "H") {
        const hintBtn = document.getElementById("hintBtn");
        if (hintBtn) {
          e.preventDefault();
          hintBtn.click();
          return;
        }
      }

      // s -> show solution or check answer
      if (e.key === "s" || e.key === "S") {
        const ansBtn = document.getElementById("answerBtn") || document.getElementById("showSol") || document.getElementById("stuckBtn");
        if (ansBtn) {
          e.preventDefault();
          ansBtn.click();
          return;
        }
      }

      // m -> toggle solved
      if (e.key === "m" || e.key === "M") {
        const solveBtn = document.getElementById("solveBtn");
        const unsolveBtn = document.getElementById("unsolveBtn");
        if (solveBtn) {
          e.preventDefault();
          solveBtn.click();
          return;
        } else if (unsolveBtn) {
          e.preventDefault();
          unsolveBtn.click();
          return;
        }
      }

      // 1, 2, 3 -> spaced repetition ratings
      if (e.key === "1") {
        const hardBtn = document.getElementById("rateHard");
        if (hardBtn) {
          e.preventDefault();
          hardBtn.click();
          return;
        }
      }
      if (e.key === "2") {
        const medBtn = document.getElementById("rateMed");
        if (medBtn) {
          e.preventDefault();
          medBtn.click();
          return;
        }
      }
      if (e.key === "3") {
        const easyBtn = document.getElementById("rateEasy");
        if (easyBtn) {
          e.preventDefault();
          easyBtn.click();
          return;
        }
      }

      // r -> focus reasoning box
      if (e.key === "r" || e.key === "R") {
        const rInput = document.getElementById("reasoningInput");
        if (rInput) {
          e.preventDefault();
          rInput.focus();
          return;
        }
      }
    }
  });
}

let REPO_PREFIX = "";
async function init() {
  initTheme();
  initFontSize();
  initSpacing();
  initAssistant();
  initProgressFromCache();
  initKeyboardShortcuts();
  try { MODULES = (await (await fetch("/api/modules")).json()).modules || []; } catch (e) { MODULES = []; }
  MOD = MODULES.find((m) => m.id === MID) || null;
  if (!MOD && location.hash.length > 2 && MODULES.length) {  // old bookmark like /#/docs/x: open it in the first module
    location.replace(`/${MODULES[0].id}/${location.hash}`); return;
  }
  const sel = document.getElementById("modSel");
  if (MODULES.length) {
    sel.innerHTML = `<option value="">All modules</option>` + MODULES.map((m) => `<option value="${esc(m.id)}" ${MOD && m.id === MOD.id ? "selected" : ""}>${esc(m.name)}</option>`).join("");
    sel.hidden = false;
    sel.onchange = () => (location.href = sel.value ? `/${sel.value}/` : "/");
  }
  if (!MOD) {
    document.getElementById("gsearch").hidden = true;
    window.addEventListener("hashchange", routeHub);
    return routeHub();
  }
  const T = TYPES[MOD.type] || TYPES.project;
  document.getElementById("nav").innerHTML = T.nav.map(([r, l]) => `<a href="#/${r}" data-r="${r}">${l}</a>`).join("");
  document.getElementById("gq").placeholder = T.search;
  document.getElementById("brandName").textContent = MOD.name;
  document.title = MOD.name + " – TaskDashboard";
  if (MOD.type === "project") {
    try {
      const o = await api("overview");
      REPO_PREFIX = o.repo ? o.repo + "/" : "";
      document.title = o.project + " – TaskDashboard";
    } catch (e) { /* keep defaults */ }
  }
  window.addEventListener("hashchange", route);
  route();
}

function routeHub() {
  const { section } = parseHash();
  document.getElementById("settingsToggle")?.classList.toggle("on", section === "settings");
  if (section === "settings") {
    return viewSettings();
  }
  return viewHub();
}

async function route() {
  hideGlossaryPopover();
  const { section, rest, q } = parseHash();
  setNav(section);
  document.getElementById("settingsToggle")?.classList.toggle("on", section === "settings");
  document.getElementById("nav").classList.remove("open");
  document.getElementById("menuBtn").setAttribute("aria-expanded", "false");
  if (section === "settings") {
    return viewSettings();
  }
  const views = (TYPES[MOD.type] || TYPES.project).views();
  const view = views[section] || views[""];
  try { await view(rest, q); }
  catch (e) { $app.innerHTML = `<div class="page"><div class="card"><h3>Something went wrong</h3><p class="muted">${esc(e.message)}</p></div></div>`; console.error(e); }
}

/* ---------- Settings: document paths & options ---------- */
async function viewSettings() {
  document.title = "Settings – TaskDashboard";
  $app.innerHTML = `<div class="page"><div class="loading">Loading dashboard & path settings…</div></div>`;

  let data;
  try {
    const res = await fetch(MOD ? "api/settings" : "/api/settings", {
      headers: { "X-TaskDashboard": "1" }
    });
    data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
  } catch (err) {
    $app.innerHTML = `
      <div class="page">
        <div class="card">
          <h3>Failed to load settings</h3>
          <p class="muted">${esc(err.message)}</p>
          <a href="#" class="btn primary">Return to Home</a>
        </div>
      </div>
    `;
    return;
  }

  let modules = (data.modules || []).map(m => ({
    id: m.id,
    name: m.name,
    type: m.type || "project",
    root: m.root || "",
    mounts: m.mounts ? Object.fromEntries(Object.entries(m.mounts).map(([k, v]) => [k, typeof v === "object" ? v.raw : v])) : {},
    notes_dir: m.notes_dir || "",
    description: m.description || "",
    root_exists: m.root_exists,
    resolved_root: m.resolved_root
  }));

  let port = data.port || 8765;

  function render() {
    const sys = data.system || {};
    const suggestions = data.suggestions || [];

    const moduleCardsHtml = modules.map((m, idx) => {
      const isCourse = m.type === "course";
      const materialsPath = m.mounts?.materials || "";

      return `
        <div class="settings-module-card" data-idx="${idx}">
          <div class="settings-module-top">
            <div class="row" style="gap:8px;align-items:center">
              <span class="badge ${isCourse ? "pill-accent" : "b-T2"}">${isCourse ? "Course" : "Project"}</span>
              <strong style="font-size:1.05rem">${esc(m.name || m.id || "New Module")}</strong>
              <span class="settings-module-id-badge">/${esc(m.id)}/</span>
            </div>
            <div class="row" style="gap:6px">
              <button type="button" class="btn quiet small del-module-btn" data-idx="${idx}" title="Delete module">🗑️ Remove</button>
            </div>
          </div>

          <div class="settings-form-grid">
            <div class="settings-field">
              <label class="settings-label" for="mod_name_${idx}">Module Name</label>
              <input type="text" id="mod_name_${idx}" class="mod-name-input" data-idx="${idx}" value="${esc(m.name)}" placeholder="e.g. Machine Learning 1">
            </div>

            <div class="settings-field">
              <label class="settings-label" for="mod_id_${idx}">URL Slug / ID</label>
              <input type="text" id="mod_id_${idx}" class="mod-id-input" data-idx="${idx}" value="${esc(m.id)}" placeholder="e.g. ml1" pattern="^[a-z0-9_-]+$">
            </div>

            <div class="settings-field">
              <label class="settings-label" for="mod_type_${idx}">Module Type</label>
              <select id="mod_type_${idx}" class="mod-type-select" data-idx="${idx}">
                <option value="course" ${isCourse ? "selected" : ""}>Course (Study plan, exam dates, exercises & solutions)</option>
                <option value="project" ${!isCourse ? "selected" : ""}>Project (Docs, datasets, experiments, code pairing)</option>
              </select>
            </div>

            <div class="settings-field full-width">
              <label class="settings-label" for="mod_root_${idx}">
                <span>📁 Document & Project Root Folder</span>
                <span class="settings-path-status ${m.root_exists ? "ok" : "missing"}" id="root_status_${idx}">
                  ${m.root_exists ? "✓ Exists on this PC" : "✕ Folder not found"}
                </span>
              </label>
              <div class="settings-input-group">
                <input type="text" id="mod_root_${idx}" class="mod-root-input mono" data-idx="${idx}" value="${esc(m.root)}" placeholder="e.g. ~/Projects/ML1 or C:\\Users\\...\\ML1">
                <button type="button" class="btn small settings-test-btn" data-target="mod_root_${idx}" data-status="root_status_${idx}">Test Path</button>
              </div>
              <span class="settings-hint">The main folder containing this module's repository, <code>course.json</code>, or documentation.</span>
            </div>

            ${isCourse ? `
              <div class="settings-field full-width">
                <label class="settings-label" for="mod_mat_${idx}">
                  <span>📚 Course Materials & PDFs Folder (mounts.materials)</span>
                  <span class="settings-path-status" id="mat_status_${idx}"></span>
                </label>
                <div class="settings-input-group">
                  <input type="text" id="mod_mat_${idx}" class="mod-mat-input mono" data-idx="${idx}" value="${esc(materialsPath)}" placeholder="e.g. G:/My Drive/05_Uni/ML1 or ~/Documents/ML1">
                  <button type="button" class="btn small settings-test-btn" data-target="mod_mat_${idx}" data-status="mat_status_${idx}">Test Path</button>
                </div>
                <span class="settings-hint">Points to your lecture PDFs, slides, and past exams (local directory or Google Drive / OneDrive sync folder).</span>
              </div>
            ` : ""}

            <div class="settings-field full-width">
              <label class="settings-label" for="mod_notes_${idx}">
                <span>📝 Obsidian Notes Directory (notes_dir)</span>
                <span class="settings-path-status" id="notes_status_${idx}"></span>
              </label>
              <div class="settings-input-group">
                <input type="text" id="mod_notes_${idx}" class="mod-notes-input mono" data-idx="${idx}" value="${esc(m.notes_dir)}" placeholder="e.g. G:/My Drive/04_Notes/obsidian/Obsidian-vault-1/ML1">
                <button type="button" class="btn small settings-test-btn" data-target="mod_notes_${idx}" data-status="notes_status_${idx}">Test Path</button>
              </div>
              <span class="settings-hint">Where markdown notes are saved so they automatically sync into your Obsidian vault.</span>
            </div>

            <div class="settings-field full-width">
              <label class="settings-label" for="mod_desc_${idx}">Description (optional)</label>
              <input type="text" id="mod_desc_${idx}" class="mod-desc-input" data-idx="${idx}" value="${esc(m.description)}" placeholder="Short summary shown on the home page">
            </div>
          </div>
        </div>
      `;
    }).join("");

    const suggestionsHtml = suggestions.length ? `
      <div class="settings-card">
        <div class="settings-card-header">
          <h2 class="settings-card-title">🔍 Detected Folders on this Computer</h2>
          <span class="muted small">Click any chip to copy the path</span>
        </div>
        <p class="settings-hint" style="margin:0">Common directories found on <b>${esc(sys.hostname || "this PC")}</b> (${esc(sys.os)}):</p>
        <div class="settings-suggestions">
          ${suggestions.map(s => `
            <button type="button" class="settings-chip copy-chip-btn" data-path="${esc(s.path)}" title="Click to copy path: ${esc(s.path)}">
              ${esc(s.label)}: <span class="muted">${esc(s.path)}</span>
            </button>
          `).join("")}
        </div>
      </div>
    ` : "";

    $app.innerHTML = `
      <div class="settings-page">
        <div class="settings-header">
          <div class="row" style="justify-content:space-between">
            <div>
              <h1>⚙️ Settings & Document Paths</h1>
              <p>Configure document roots, PDF materials, notes vaults, and dashboard preferences for this computer.</p>
            </div>
            <div class="row" style="gap:8px">
              <a href="#" class="btn quiet">← Home</a>
            </div>
          </div>

          <div class="settings-context-bar">
            <span class="settings-context-item">
              <span class="settings-context-label">Current PC:</span>
              <span>${esc(sys.os)} (${esc(sys.user)})</span>
            </span>
            <span class="settings-context-item">
              <span class="settings-context-label">Home:</span>
              <span class="mono">${esc(sys.home)}</span>
            </span>
            <span class="settings-context-item">
              <span class="settings-context-label">Config:</span>
              <span class="mono">${esc(data.config_path)}</span>
            </span>
            <span class="settings-context-item">
              <span class="settings-context-label">Port:</span>
              <span class="mono">${esc(port)}</span>
            </span>
          </div>
        </div>

        <div class="settings-alert" id="settingsAlert"></div>

        <div class="settings-card">
          <div class="settings-card-header">
            <h2 class="settings-card-title">📁 Configured Modules (${modules.length})</h2>
            <div class="row" style="gap:8px">
              <button type="button" class="btn small" id="testAllPathsBtn">🔍 Test All Paths</button>
              <button type="button" class="btn small primary" id="addModuleBtn">+ Add Module</button>
            </div>
          </div>

          <div class="settings-module-list" id="settingsModuleList">
            ${moduleCardsHtml || '<div class="empty">No modules configured yet. Click "+ Add Module" to add your first course or project!</div>'}
          </div>
        </div>

        ${suggestionsHtml}

        <div class="settings-card">
          <div class="settings-card-header">
            <h2 class="settings-card-title">🛠️ Server & General Settings</h2>
          </div>
          <div class="settings-form-grid">
            <div class="settings-field">
              <label class="settings-label" for="serverPort">Server Port</label>
              <input type="number" id="serverPort" value="${esc(port)}" min="1024" max="65535" style="max-width:180px">
              <span class="settings-hint">Default 8765. Changing port takes effect on the next server start.</span>
            </div>
            <div class="settings-field">
              <label class="settings-label">Local AI Tutor (Ollama)</label>
              <div class="row" style="margin-top:6px;gap:8px">
                <span class="status-dot ${data.ollama_status ? "online" : "offline"}"></span>
                <span>${data.ollama_status ? "Ollama running (http://127.0.0.1:11434)" : "Ollama offline or not installed"}</span>
              </div>
              <span class="settings-hint">Runs 100% locally on your GPU for lesson Q&A and thought process critiques.</span>
            </div>
          </div>
        </div>

        <div class="settings-card">
          <div class="settings-card-header">
            <h2 class="settings-card-title">🔄 Backup & Transfer Configuration</h2>
          </div>
          <p class="settings-hint" style="margin:0">Export your configuration to a JSON file to transfer your setup to another computer, or import an existing configuration.</p>
          <div class="row" style="gap:10px">
            <button type="button" class="btn small" id="exportConfigBtn">📥 Export config.json</button>
            <label class="btn small" style="margin:0;cursor:pointer">
              📤 Import config.json
              <input type="file" id="importConfigFile" accept=".json" style="display:none">
            </label>
          </div>
        </div>

        <div class="settings-actions-bar">
          <div class="row" style="gap:8px">
            <a href="#" class="btn">Cancel</a>
            <span class="muted small" id="saveHint">Click Save to update config.json and reload live</span>
          </div>
          <div class="row" style="gap:10px">
            <button type="button" class="btn primary" id="saveSettingsBtn" style="font-size:1rem;padding:9px 24px">💾 Save & Apply Settings</button>
          </div>
        </div>
      </div>
    `;

    wireEvents();
  }

  function syncInputs() {
    modules.forEach((m, idx) => {
      const nameIn = document.getElementById(`mod_name_${idx}`);
      const idIn = document.getElementById(`mod_id_${idx}`);
      const typeIn = document.getElementById(`mod_type_${idx}`);
      const rootIn = document.getElementById(`mod_root_${idx}`);
      const matIn = document.getElementById(`mod_mat_${idx}`);
      const notesIn = document.getElementById(`mod_notes_${idx}`);
      const descIn = document.getElementById(`mod_desc_${idx}`);

      if (nameIn) m.name = nameIn.value.trim();
      if (idIn) m.id = idIn.value.trim().toLowerCase();
      if (typeIn) m.type = typeIn.value;
      if (rootIn) m.root = rootIn.value.trim();
      if (matIn) {
        if (!m.mounts) m.mounts = {};
        const v = matIn.value.trim();
        if (v) m.mounts.materials = v;
        else delete m.mounts.materials;
      }
      if (notesIn) m.notes_dir = notesIn.value.trim();
      if (descIn) m.description = descIn.value.trim();
    });

    const portIn = document.getElementById("serverPort");
    if (portIn) port = parseInt(portIn.value, 10) || 8765;
  }

  async function testPathElement(inputEl, statusEl) {
    if (!inputEl || !statusEl) return;
    const path = inputEl.value.trim();
    if (!path) {
      statusEl.className = "settings-path-status";
      statusEl.textContent = "Empty";
      return;
    }
    statusEl.className = "settings-path-status loading";
    statusEl.textContent = "Checking…";
    try {
      const res = await fetch(MOD ? "api/settings/test_path" : "/api/settings/test_path", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
        body: JSON.stringify({ path })
      });
      const info = await res.json();
      if (info.exists) {
        statusEl.className = "settings-path-status ok";
        statusEl.textContent = `✓ Exists (${info.is_dir ? `${info.items_count ?? ""} items` : "file"})`;
        statusEl.title = `Resolved: ${info.resolved}`;
      } else {
        statusEl.className = "settings-path-status missing";
        statusEl.textContent = info.parent_exists ? "✕ Not found (parent exists)" : "✕ Path not found";
        statusEl.title = `Resolved to: ${info.resolved}`;
      }
    } catch (e) {
      statusEl.className = "settings-path-status missing";
      statusEl.textContent = "✕ Error";
    }
  }

  function wireEvents() {
    document.querySelectorAll(".settings-test-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const inputEl = document.getElementById(btn.dataset.target);
        const statusEl = document.getElementById(btn.dataset.status);
        testPathElement(inputEl, statusEl);
      });
    });

    document.querySelectorAll(".mod-root-input, .mod-mat-input, .mod-notes-input").forEach(input => {
      input.addEventListener("change", () => {
        const btn = input.parentElement?.querySelector(".settings-test-btn");
        if (btn) btn.click();
      });
    });

    document.querySelectorAll(".mod-type-select").forEach(sel => {
      sel.addEventListener("change", () => {
        syncInputs();
        render();
      });
    });

    document.querySelectorAll(".del-module-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.dataset.idx, 10);
        if (confirm(`Remove module "${modules[idx]?.name || modules[idx]?.id}"?`)) {
          syncInputs();
          modules.splice(idx, 1);
          render();
        }
      });
    });

    document.getElementById("addModuleBtn")?.addEventListener("click", () => {
      syncInputs();
      modules.push({
        id: `module-${modules.length + 1}`,
        name: `New Module ${modules.length + 1}`,
        type: "course",
        root: "~/Projects/NewModule",
        mounts: { materials: "~/Documents/Materials" },
        notes_dir: "~/Documents/Notes",
        description: "",
        root_exists: false
      });
      render();
    });

    document.getElementById("testAllPathsBtn")?.addEventListener("click", () => {
      document.querySelectorAll(".settings-test-btn").forEach(b => b.click());
    });

    document.querySelectorAll(".copy-chip-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const path = btn.dataset.path;
        if (path) {
          navigator.clipboard.writeText(path).then(() => {
            const original = btn.innerHTML;
            btn.innerHTML = `✓ Copied: <span class="muted">${esc(path)}</span>`;
            setTimeout(() => { btn.innerHTML = original; }, 1400);
          }).catch(() => {
            prompt("Copy path:", path);
          });
        }
      });
    });

    document.getElementById("exportConfigBtn")?.addEventListener("click", () => {
      syncInputs();
      const payload = {
        port,
        modules: modules.map(m => {
          const mod = { id: m.id, name: m.name, type: m.type, root: m.root };
          if (m.mounts && Object.keys(m.mounts).length) mod.mounts = m.mounts;
          if (m.notes_dir) mod.notes_dir = m.notes_dir;
          if (m.description) mod.description = m.description;
          return mod;
        })
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "taskdashboard-config.json";
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById("importConfigFile")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (evt) => {
        try {
          const imported = JSON.parse(evt.target.result);
          if (imported.modules && Array.isArray(imported.modules)) {
            modules = imported.modules.map(m => ({
              id: m.id || "",
              name: m.name || m.id || "",
              type: m.type || "project",
              root: m.root || "",
              mounts: m.mounts || {},
              notes_dir: m.notes_dir || "",
              description: m.description || ""
            }));
            if (imported.port) port = imported.port;
            render();
            const alertEl = document.getElementById("settingsAlert");
            if (alertEl) {
              alertEl.className = "settings-alert warn is-shown";
              alertEl.innerHTML = `<strong>Config imported.</strong> Please review folder paths for this PC and click "💾 Save & Apply Settings" to activate.`;
            }
          } else {
            alert("JSON file does not contain a 'modules' array.");
          }
        } catch (err) {
          alert("Invalid JSON file: " + err.message);
        }
      };
      reader.readAsText(file);
    });

    document.getElementById("saveSettingsBtn")?.addEventListener("click", saveSettingsAction);
  }

  async function saveSettingsAction() {
    syncInputs();
    const alertEl = document.getElementById("settingsAlert");
    const saveBtn = document.getElementById("saveSettingsBtn");
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving…"; }

    try {
      const payload = {
        port,
        modules: modules.map(m => {
          const mod = {
            id: m.id,
            name: m.name,
            type: m.type,
            root: m.root
          };
          if (m.mounts && Object.keys(m.mounts).length) mod.mounts = m.mounts;
          if (m.notes_dir) mod.notes_dir = m.notes_dir;
          if (m.description) mod.description = m.description;
          return mod;
        })
      };

      const res = await fetch(MOD ? "api/settings" : "/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
        body: JSON.stringify(payload)
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || res.statusText);

      if (result.modules) {
        MODULES = result.modules;
        const sel = document.getElementById("modSel");
        if (sel) {
          sel.innerHTML = `<option value="">All modules</option>` + MODULES.map((m) => `<option value="${esc(m.id)}" ${MOD && m.id === MOD.id ? "selected" : ""}>${esc(m.name)}</option>`).join("");
        }
        if (MOD) {
          MOD = MODULES.find(m => m.id === MOD.id) || null;
        }
      }

      if (alertEl) {
        alertEl.className = "settings-alert ok is-shown";
        let html = `<strong>✓ Settings saved successfully!</strong> <code>config.json</code> has been updated and applied live.`;
        if (result.warnings && result.warnings.length) {
          html += `<div style="margin-top:8px"><strong>Notice on some paths:</strong><ul style="margin:4px 0 0;padding-left:18px">${result.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul></div>`;
        }
        alertEl.innerHTML = html;
        alertEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } catch (err) {
      if (alertEl) {
        alertEl.className = "settings-alert err is-shown";
        alertEl.innerHTML = `<strong>Error saving settings:</strong> ${esc(err.message)}`;
        alertEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "💾 Save & Apply Settings"; }
    }
  }

  render();
}

/* ---------- Start page: all modules ---------- */
function viewHub() {
  const item = (m) => {
    const p = m.progress;
    const status = p && p.total ? `${p.done} of ${p.total} topics done${p.active ? `, ${p.active} in progress` : ""}` : "";
    return `<a class="card modcard" href="/${enc(m.id)}/"><div class="name">${esc(m.name)}</div>
      <div>${esc(m.title && m.title !== m.name ? m.title : "")}</div>
      <p class="muted" style="margin:6px 0 0">${esc(m.description || m.subtitle || "")}</p>
      ${status ? `<p class="small" style="margin:10px 0 0">${status}</p>` : ""}
      ${m.error ? `<p class="no small" style="margin:8px 0 0">${esc(m.error)}</p>` : ""}</a>`;
  };
  const groups = [["course", "Courses"], ["project", "Projects"]].map(([t, l]) => [l, MODULES.filter((m) => m.type === t)]).filter(([, l]) => l.length);
  document.title = "TaskDashboard";

  const hasMissingPaths = MODULES.some(m => m.error || m.missing || m.root_exists === false);

  $app.innerHTML = `<div class="page">
    ${hasMissingPaths ? `
      <div class="hub-warning-banner">
        <div class="hub-warning-text">
          <div class="hub-warning-title">⚠️ Some document/folder paths were not found on this computer</div>
          <div class="hub-warning-desc">If you recently moved TaskDashboard to another PC or drive letters changed, update your folder paths in Settings.</div>
        </div>
        <a href="#/settings" class="btn primary small">Configure Paths in Settings</a>
      </div>
    ` : ""}
    <div class="row" style="justify-content:space-between;align-items:baseline;margin-bottom:8px">
      <h1 style="margin:0">Your courses and projects</h1>
      <a href="#/settings" class="btn quiet small">⚙️ Settings & Paths</a>
    </div>
    <p class="lead">Pick one to open it, or <a href="#/settings">open Settings</a> to configure document paths, course materials, and notes folders for this PC.</p>
    ${groups.map(([l, list]) => `<h2>${l}</h2><div class="modules">${list.map(item).join("")}</div>`).join("") || '<p class="empty">No modules are configured. Copy config.example.json to config.json or add them in <a href="#/settings">Settings</a>.</p>'}</div>`;
}
document.getElementById("menuBtn").onclick = (e) => { const open = document.getElementById("nav").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", String(open)); };
document.getElementById("gsearch").onsubmit = (e) => { e.preventDefault(); const v = document.getElementById("gq").value.trim(); if (v) location.hash = `#/search?q=${enc(v)}`; };
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) { e.preventDefault(); document.getElementById("gq").focus(); }
});

/* ---------- Overview ---------- */
async function viewOverview() {
  const o = await api("overview");
  const s = o.stats;
  const area = (a) => `<a class="card" href="${a.readme ? "#/docs/" + a.readme : "#/files/" + a.path}">
      <h3>${esc(a.name)}/</h3><div class="muted small">${esc(a.summary || a.title)}</div></a>`;
  $app.innerHTML = `<div class="page">
    <div class="hero"><div><h1>${esc(o.project)}</h1><p class="muted" style="max-width:760px;margin:0">${esc(o.intro)}</p></div></div>
    <div class="grid g4">
      ${stat(s.course_pairs, "Course pairs (annotations_2002)", "#/data")}
      ${stat(s.unique_functions, "Unique functions in the catalogue", "#/pairing")}
      ${stat(s.corrections, "Label corrections recorded", "#/files/" + (o.repo ? o.repo + "/" : "") + "labelstudio/corrected/changes.csv")}
      ${stat(s.llm_runs, "LLM labelling runs", "#/experiments")}
      ${stat(s.pair_datasets, "Pair datasets found", "#/data")}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Course labels by clone type</h3>${s.clone_types ? bars(s.clone_types, { order: ["T1", "T2", "T3", "T4", "Not clones"] }) : '<p class="muted">No annotations_2002.json found.</p>'}</div>
      <div class="card"><h3>Weekly meetings</h3><ul class="list">${o.meetings.map((m) => `<li><a href="#/docs/${m.path}">${esc(m.title)}</a></li>`).join("") || '<li class="muted">None yet</li>'}</ul></div>
    </div>
    <h2>Project areas</h2>
    <div class="grid g3">${o.areas.map(area).join("")}</div>
    <div class="grid g2" style="margin-top:28px">
      <div class="card"><h3>Recently changed docs</h3><ul class="list">${o.recent.map((d) => `<li><a href="#/docs/${d.path}">${esc(d.title)}</a><span class="sp"></span><span class="muted small">${ago(d.mtime)}</span></li>`).join("")}</ul></div>
      <div class="card"><h3>Recent commits</h3><ul class="list">${o.git.map((g) => `<li><span class="mono muted">${esc(g.hash)}</span><span>${esc(g.subject)}</span><span class="sp"></span><span class="muted small" style="white-space:nowrap">${esc(g.author)} · ${esc(g.date)}</span></li>`).join("") || '<li class="muted">No git history</li>'}</ul></div>
    </div>
    <p class="muted small" style="margin-top:26px">Showing files under <span class="mono">${esc(o.root)}</span>. Pages read the files live; reload to see changes.</p>
  </div>`;
}
const stat = (v, l, href) => `<a class="card stat" href="${href}"><div class="v">${fmt(v)}</div><div class="l">${esc(l)}</div></a>`;

/* ---------- Docs ---------- */
function groupDocs(docs) {
  const groups = {};
  for (const d of docs) {
    const parts = d.path.split("/");
    let g;
    if (MOD.type === "course") g = parts.length === 1 ? "Course folder" : parts.slice(0, -1).join(" / ");
    else if (parts.length === 1) g = "Project root";
    else if (parts[1] === "docs") g = parts.length > 3 ? "docs / " + parts[2] : "docs";
    else g = parts.slice(1, -1).join(" / ") || parts[0];
    (groups[g] = groups[g] || []).push(d);
  }
  const order = ["docs", "docs / meetings", "docs / experiments", "docs / pairing"];
  return Object.entries(groups).sort((a, b) => {
    const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]);
    return (ia < 0 ? 50 : ia) - (ib < 0 ? 50 : ib) || a[0].localeCompare(b[0]);
  });
}

/* Exercise files hold hints and solutions: in a course they only open on the practice page,
   where the solution stays hidden until "Show solution" is clicked. */
async function toPractice(path) {
  if (MOD.type !== "course" || !/^exercises\/.+\.md$/.test(path || "")) return false;
  const c = await api("course");
  const t = c.topics.find((x) => x.exercises && x.exercises.path === path);
  location.replace(t ? `#/practice/${enc(t.id)}` : "#/practice");
  return true;
}

async function viewDocs(path, q) {
  if (await toPractice(path)) return;
  const docs = (await api("docs")).docs.filter((d) => MOD.type !== "course" || !d.path.startsWith("exercises/"));
  if (!docs.length) {
    $app.innerHTML = `<div class="page"><h1>${MOD.type === "course" ? "Notes" : "Docs"}</h1><div class="empty">No Markdown files yet. Add <span class="mono">.md</span> files to the module folder${MOD.type === "course" ? " (for example <span class=\"mono\">notes/</span>)" : ""}.</div></div>`;
    return;
  }
  if (!path) {
    const readme = docs.find((d) => /(^|\/)docs\/README\.md$/.test(d.path)) || docs.find((d) => d.path.endsWith("README.md")) || docs[0];
    location.replace("#/docs/" + readme.path); return;
  }
  const f = await api("file", { path });
  const side = groupDocs(docs).map(([g, list]) => `<div class="grp">${esc(g)}</div>` +
    list.sort((a, b) => g.includes("meetings") || g.includes("experiments") ? b.path.localeCompare(a.path) : a.path.localeCompare(b.path))
      .map((d) => `<a href="#/docs/${d.path}" class="${d.path === path ? "on" : ""}" title="${esc(d.path)}">${esc(d.title)}</a>`).join("")).join("");
  const crumbs = path.split("/").map((p, i, arr) => i === arr.length - 1 ? `<span>${esc(p)}</span>` : `<a href="#/files/${arr.slice(0, i + 1).join("/")}">${esc(p)}</a>`).join(" / ");
  const body = renderMarkdown(f.text || "", path);
  $app.innerHTML = `<div class="split"><aside class="side">
    <div class="side-scroll">
      <input type="search" id="docFilter" placeholder="Filter docs…" aria-label="Filter docs" style="width:100%;margin-bottom:8px">
      <div class="tree" id="docTree">${side}</div>
    </div>
    <div class="resizer" data-resize="side" title="Drag to resize sidebar (double-click to reset)"></div>
  </aside>
    <section class="content"><div class="doc-head"><span class="crumbs">${crumbs}</span><span class="row" style="gap:14px"><span>Updated ${ago(f.mtime)}</span><a href="raw/${path}" target="_blank" rel="noopener">Raw file</a></span></div>
    <article class="md" id="md">${body}</article></section><nav class="toc" id="toc"></nav></div>`;
  const md = document.getElementById("md");
  wireAnchors(md);
  const hs = [...md.querySelectorAll("h2,h3")];
  const hasToc = hs.length > 2;
  document.querySelector(".split")?.classList.toggle("with-toc", hasToc);
  document.getElementById("toc").innerHTML = hasToc ? `<div class="muted small" style="font-weight:600;margin-bottom:4px">On this page</div>` + hs.map((h) => `<a class="${h.tagName.toLowerCase()}" data-anchor="${h.id}" style="cursor:pointer">${headingTocHtml(h)}</a>`).join("") : "";
  wireAnchors(document.getElementById("toc"));
  if (q.a) { const el = document.getElementById(q.a); if (el) el.scrollIntoView(); } else window.scrollTo(0, 0);
  if (q.hl) highlightText(md, q.hl);
  const tree = document.getElementById("docTree");
  tree.querySelector("a.on")?.scrollIntoView({ block: "center" });
  document.getElementById("docFilter").oninput = (e) => {
    const v = e.target.value.toLowerCase();
    tree.querySelectorAll("a").forEach((a) => (a.style.display = !v || (a.textContent + a.title).toLowerCase().includes(v) ? "" : "none"));
  };
}

function highlightText(root, term) {
  const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  let first = null;
  for (const n of nodes) {
    if (!rx.test(n.nodeValue)) continue; rx.lastIndex = 0;
    const span = document.createElement("span");
    span.innerHTML = esc(n.nodeValue).replace(new RegExp(esc(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (m) => `<mark class="hl">${m}</mark>`);
    n.replaceWith(span); first = first || span;
  }
  first?.scrollIntoView({ block: "center" });
}

/* ---------- Search ---------- */
async function viewSearch(_, q) {
  const term = q.q || "";
  document.getElementById("gq").value = term;
  const scope = q.scope || "docs";
  $app.innerHTML = `<div class="page"><h1>Search</h1><div class="loading">Searching…</div></div>`;
  const { results } = await api("search", { q: term, scope: scope === "all" ? "all" : scope === "slides" ? "slides" : "docs" });
  const re = new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi");
  const mark = (s) => esc(s).replace(re, '<mark class="hl">$1</mark>');
  $app.innerHTML = `<div class="page"><h1>Search: “${esc(term)}”</h1>
    <div class="tabs">
      <a href="#/search?q=${enc(term)}" class="${scope === "docs" ? "on" : ""}">Docs &amp; Slides</a>
      <a href="#/search?q=${enc(term)}&scope=slides" class="${scope === "slides" ? "on" : ""}">Slides only (PDF)</a>
      <a href="#/search?q=${enc(term)}&scope=all" class="${scope === "all" ? "on" : ""}">All text files (code, CSV, XML)</a>
    </div>
    <p class="muted">${results.length} result${results.length === 1 ? "" : "s"}${results.length >= 120 ? " (first 120)" : ""}</p>
    ${results.map((r) => {
      const isPdf = r.kind === "pdf" || r.path.endsWith(".pdf");
      const link = r.practice ? `#/practice/${enc(r.practice.topic)}/${enc(r.practice.num)}`
        : isPdf ? `#/materials/${r.path}${r.page ? "?page=" + enc(r.page) : ""}`
        : r.path.endsWith(".md") ? `#/docs/${r.path}?hl=${enc(term)}`
        : `#/files/${r.path}`;
      const badge = isPdf ? `<span class="badge pill-slide">📄 Slide p. ${r.page || 1}</span>` : `<span class="badge">${r.count}×</span>`;
      return `<div class="card" style="margin-bottom:10px">
        <div class="row">
          <a href="${link}"><b>${esc(r.title)}</b></a>
          <span class="muted small mono">${esc(r.path)}</span>
          <span class="sp"></span>
          ${badge}
        </div>
        <ul class="list small">${r.hits.map((h) => `<li><span class="mono muted">${h.line}</span><span>${mark(h.text)}</span></li>`).join("")}</ul>
      </div>`;
    }).join("") || '<div class="empty">No matches.</div>'}</div>`;
}

/* ---------- Files ---------- */
async function viewFiles(path) {
  path = path.replace(/\/$/, "");
  if (await toPractice(path)) return;
  let f = null, t = null;
  try { t = await api("tree", { path }); } catch (e) { f = await api("file", { path }); }
  const crumbs = `<a href="#/files">root</a>` + (path ? " / " + path.split("/").map((p, i, arr) => i === arr.length - 1 ? `<span>${esc(p)}</span>` : `<a href="#/files/${arr.slice(0, i + 1).join("/")}">${esc(p)}</a>`).join(" / ") : "");
  if (t) {
    $app.innerHTML = `<div class="page"><div class="doc-head"><span class="crumbs">${crumbs}</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th class="num">Size</th><th>Modified</th></tr></thead><tbody>
      ${path ? `<tr class="click" data-href="#/files/${path.split("/").slice(0, -1).join("/")}"><td><a href="#/files/${path.split("/").slice(0, -1).join("/")}" style="color:inherit">Up one folder</a></td><td></td><td></td></tr>` : ""}
      ${t.entries.map((e) => `<tr class="click" data-href="${e.dir ? "#/files/" + e.path : e.name.endsWith(".md") ? "#/docs/" + e.path : "#/files/" + e.path}">
        <td><span aria-hidden="true">${e.dir ? "📁" : "📄"}</span> <a href="${e.dir ? "#/files/" + e.path : e.name.endsWith(".md") ? "#/docs/" + e.path : "#/files/" + e.path}" style="color:inherit">${esc(e.name)}${e.dir ? "/" : ""}</a></td><td class="num muted">${e.dir ? (e.children ?? "") + " items" : bytes(e.size)}</td><td class="muted small">${ago(e.mtime)}</td></tr>`).join("")}
      </tbody></table></div>
      ${t.readme ? `<div class="card" style="margin-top:18px"><div class="muted small" style="margin-bottom:8px">README.md</div><div class="md">${renderMarkdown(t.readme, t.readme_path)}</div></div>` : ""}</div>`;
    $app.querySelectorAll("tr[data-href]").forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));
    wireAnchors($app);
    return;
  }
  let body;
  if (f.binary) {
    body = /\.(png|jpe?g|gif|svg|webp)$/i.test(path) ? `<img src="raw/${path}" style="max-width:100%">`
      : /\.pdf$/i.test(path) ? `<iframe class="pdf" src="raw/${path}"></iframe>`
      : `<div class="empty">Binary file (${bytes(f.size)}). <a href="raw/${path}" target="_blank">Open raw</a></div>`;
  } else if (f.ext === ".html") {
    body = `<iframe class="dash" src="raw/${path}"></iframe>`;
  } else if (f.csv) {
    body = csvTable(f.csv);
  } else if (f.notebook) {
    body = f.notebook.map((c) => `<div class="nb-cell">${c.type === "markdown" ? `<div class="md">${renderMarkdown(c.source, path)}</div>` :
      `<pre class="code"><code>${highlightCode(c.source, ".py")}</code></pre>${c.outputs.filter(Boolean).map((o) => `<div class="nb-out">${esc(o)}</div>`).join("")}${c.images.map((i) => `<img src="data:image/png;base64,${i}" style="max-width:100%">`).join("")}`}</div>`).join("");
  } else {
    body = `<pre class="code"><code>${withLineNumbers(highlightCode(f.text, f.ext))}</code></pre>`;
  }
  const isPdf = /\.pdf$/i.test(path);
  const withNotes = MOD.notes && (f.binary || f.ext === ".csv" || f.ext === ".ipynb" || f.ext === ".py" || f.ext === ".sol");
  $app.innerHTML = `<div class="page ${isPdf ? "pdf-file-page" : ""}" style="max-width:${isPdf ? "100%" : withNotes ? "1500px" : ""}"><div class="doc-head"><span class="crumbs">${crumbs}</span><span class="row" style="gap:14px"><span>${bytes(f.size)}</span><span>Updated ${ago(f.mtime)}</span>${withNotes ? notesToggle() : ""}<a href="raw/${path}" target="_blank" rel="noopener">Raw file</a></span></div>
    ${f.truncated ? '<p class="badge pill-warn">Large file: showing the first 2 MB only</p>' : ""}${withNotes ? `<div class="viewer ${notesHidden() ? "notes-hidden" : ""}" id="viewer"><div style="min-width:0">${body}</div>${notesAside()}</div>` : body}</div>`;
  if (withNotes) { wireNotesToggle(); notesPanel(path, path.split("/").pop()); }
  const ft = document.getElementById("csvFilter");
  if (ft) ft.oninput = () => { const v = ft.value.toLowerCase(); $app.querySelectorAll("tbody tr").forEach((tr) => (tr.style.display = !v || tr.textContent.toLowerCase().includes(v) ? "" : "none")); };
  $app.querySelectorAll("td a[data-pair]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openPairAnywhere(a.dataset.pair); }));
}

function csvTable(c) {
  const pidCol = c.header.indexOf("pair_id");
  return `<div class="row" style="margin-bottom:10px"><input type="search" id="csvFilter" placeholder="Filter rows…" aria-label="Filter rows" style="width:320px"><span class="muted small">${fmt(c.rows.length)} rows · ${c.header.length} columns</span></div>
  <div class="tbl-wrap" style="max-height:75vh"><table><thead><tr>${c.header.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>
  ${c.rows.slice(0, 5000).map((r) => `<tr>${r.map((v, i) => `<td>${i === pidCol ? `<a href="#" data-pair="${esc(v)}" class="mono">${esc(v)}</a>` : esc(v.length > 400 ? v.slice(0, 400) + "…" : v)}</td>`).join("")}</tr>`).join("")}
  </tbody></table></div>${c.rows.length > 5000 ? '<p class="muted small">First 5,000 rows shown.</p>' : ""}`;
}

async function openPairAnywhere(pid) {
  const { datasets } = await api("datasets");
  const order = datasets.filter((d) => d.labelled).concat(datasets.filter((d) => !d.labelled));
  for (const d of order) {
    try { await api("pair", { ds: d.path, id: pid }); location.hash = `#/pair?ds=${enc(d.path)}&id=${enc(pid)}`; return; } catch (e) { /* next */ }
  }
  alert("Pair " + pid + " was not found in any dataset.");
}

/* ---------- Data ---------- */
async function viewData(_, q) {
  const { datasets } = await api("datasets");
  if (!datasets.length) { $app.innerHTML = `<div class="page"><h1>Data</h1><div class="empty">No pair datasets found.</div></div>`; return; }
  const ds = q.ds || datasets[0].path;
  const params = { ds, q: q.q || "", clone_type: q.clone_type || "", relationship: q.relationship || "", label_source: q.label_source || "",
    corrected: q.corrected || "", code: q.code || "", sort: q.sort || "", offset: q.offset || 0, limit: 50 };
  const res = await api("pairs", params);
  const set = (patch) => { const n = { ...q, ds, ...patch }; if (!("offset" in patch)) delete n.offset; Object.keys(n).forEach((k) => (n[k] === "" || n[k] == null) && delete n[k]); location.hash = "#/data?" + new URLSearchParams(n); };
  const facet = (key, title, order) => {
    const all = res.all_facets[key], cur = res.facets[key];
    const keys = Object.keys(all);
    if (keys.length <= 1 && (keys[0] === "(empty)" || !keys.length)) return "";
    keys.sort(order ? (a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) : (a, b) => all[b] - all[a]);
    return `<div class="facet"><h4>${title}</h4>${keys.map((k) => `<a href="#" data-f="${key}" data-v="${esc(k)}" class="${q[key] === k ? "on" : ""}"><span>${esc(REL_SHORT[k] || k)}</span><span>${fmt(cur[k] || 0)}</span></a>`).join("")}</div>`;
  };
  const dsOpt = datasets.map((d) => `<option value="${esc(d.path)}" ${d.path === ds ? "selected" : ""}>${esc(d.path.replace(REPO_PREFIX, ""))} (${fmt(d.pairs)}${d.labelled ? "" : ", unlabelled"})</option>`).join("");
  const sortTh = (k, label, cls = "") => { const on = (q.sort || "").replace("-", "") === k; const dir = on ? (q.sort.startsWith("-") ? " ↓" : " ↑") : ""; return `<th class="sortable ${cls}" data-sort="${k}">${label}${dir}</th>`; };
  const off = res.offset;
  const ctColor = (k) => CT_COLOR[k];
  $app.innerHTML = `<div class="split"><aside class="side">
    <div class="side-scroll">
      <div class="facets">
        <div class="facet"><h4>Dataset</h4><select id="dsSel" style="width:100%">${dsOpt}</select></div>
        ${facet("clone_type", "Clone type", ["T1", "T2", "T3", "T4", "Not clones", "(empty)"])}
        ${facet("relationship", "Relationship")}
        ${facet("label_source", "Label source")}
        <div class="facet"><h4>Other</h4><a href="#" id="corrToggle" class="${q.corrected === "1" ? "on" : ""}"><span>Only pairs with corrections</span><span></span></a></div>
      </div>
    </div>
    <div class="resizer" data-resize="side" title="Drag to resize sidebar (double-click to reset)"></div>
  </aside>
    <section class="content">
      <div class="row" style="margin-bottom:14px"><h1 style="margin:0">Pair browser</h1><span class="sp"></span>
        <form id="pf" class="row"><input type="search" id="pq" value="${esc(q.q || "")}" placeholder="Pair id, function or contract…" aria-label="Search pairs" style="width:280px">
        <label class="small muted"><input type="checkbox" id="pcode" ${q.code === "1" ? "checked" : ""}> also search code</label></form></div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Clone type <span class="muted small">(${fmt(res.matched)} of ${fmt(res.total)} pairs)</span></h3>${bars(res.facets.clone_type, { order: ["T1", "T2", "T3", "T4", "Not clones"], onClick: true })}</div>
        <div class="card"><h3>Relationship</h3>${bars(res.facets.relationship, { color: () => "var(--accent)" })}</div>
      </div>
      <div class="tbl-wrap"><table><thead><tr>${sortTh("idx", "#", "num")}<th>Pair</th><th>Left function</th><th>Right function</th>${sortTh("clone_type", "Clone")}${sortTh("relationship", "Relationship")}${res.rows.some((r) => r.label_source) ? "<th>Source</th>" : ""}${res.rows.some((r) => r.similarity != null) ? sortTh("similarity", "Sim.", "num") : ""}${sortTh("left_lines", "Lines", "num")}</tr></thead><tbody>
      ${res.rows.map((r) => `<tr class="click" data-id="${esc(r.pair_id)}"><td class="num muted">${r.idx + 1}</td><td class="mono small">${esc(r.pair_id)}${r.corrected ? ' <span class="badge pill-warn" title="Has recorded corrections">corr.</span>' : ""}</td>
        <td><b>${esc(r.left_fn)}</b><div class="muted small">${esc(r.left_contract)}</div></td><td><b>${esc(r.right_fn)}</b><div class="muted small">${esc(r.right_contract)}</div></td>
        <td>${cloneBadge(r.clone_type)}</td><td>${relBadge(r.relationship)}</td>${res.rows.some((x) => x.label_source) ? `<td class="small muted">${esc(r.label_source)}</td>` : ""}
        ${res.rows.some((x) => x.similarity != null) ? `<td class="num">${r.similarity != null ? r.similarity.toFixed(3) : ""}</td>` : ""}<td class="num muted">${r.left_lines}/${r.right_lines}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">No pairs match.</td></tr>`}
      </tbody></table></div>
      <div class="row" style="margin-top:12px"><span class="muted small">${fmt(res.matched ? off + 1 : 0)}–${fmt(Math.min(off + 50, res.matched))} of ${fmt(res.matched)}</span><span class="sp"></span>
        <button class="btn" id="prev" ${off <= 0 ? "disabled" : ""}>← Prev</button><button class="btn" id="next" ${off + 50 >= res.matched ? "disabled" : ""}>Next →</button></div>
    </section></div>`;
  document.getElementById("dsSel").onchange = (e) => (location.hash = "#/data?ds=" + enc(e.target.value));
  $app.querySelectorAll(".facet a[data-f]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); set({ [a.dataset.f]: q[a.dataset.f] === a.dataset.v ? "" : a.dataset.v }); }));
  $app.querySelectorAll(".bar.click").forEach((b) => (b.onclick = () => set({ clone_type: q.clone_type === b.dataset.v ? "" : b.dataset.v })));
  document.getElementById("corrToggle").onclick = (e) => { e.preventDefault(); set({ corrected: q.corrected === "1" ? "" : "1" }); };
  document.getElementById("pf").onsubmit = (e) => { e.preventDefault(); set({ q: document.getElementById("pq").value.trim(), code: document.getElementById("pcode").checked ? "1" : "" }); };
  document.getElementById("pcode").onchange = () => document.getElementById("pf").requestSubmit();
  $app.querySelectorAll("th[data-sort]").forEach((th) => (th.onclick = () => { const k = th.dataset.sort; set({ sort: q.sort === k ? "-" + k : q.sort === "-" + k ? "" : k }); }));
  document.getElementById("prev").onclick = () => set({ offset: Math.max(0, off - 50) });
  document.getElementById("next").onclick = () => set({ offset: off + 50 });
  $app.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `#/pair?ds=${enc(ds)}&id=${enc(tr.dataset.id)}`)));
}

async function viewPair(_, q) {
  const p = await api("pair", { ds: q.ds, id: q.id });
  const plain = q.view === "plain";
  const meta = (m) => `<dl class="meta-kv">${Object.entries(m).map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  const go = (id) => `#/pair?ds=${enc(q.ds)}&id=${enc(id)}${plain ? "&view=plain" : ""}`;
  const llm = p.llm.length ? `<div class="card"><h3>LLM labels</h3><div class="tbl-wrap"><table><thead><tr><th>Run</th><th>Setup</th><th>Clone</th><th>Relationship</th><th>Reasoning</th></tr></thead><tbody>
      ${p.llm.map((l) => `<tr><td class="small mono">${esc(l.run.split("/").slice(-2).join("/"))}</td><td>${esc(l.setup)}</td>
        <td>${cloneBadge(l.clone_type)} ${l.matches ? (l.matches.clone_type ? '<span class="ok">✓</span>' : '<span class="no">✗</span>') : ""}</td>
        <td>${relBadge(l.relationship)} ${l.matches ? (l.matches.relationship ? '<span class="ok">✓</span>' : '<span class="no">✗</span>') : ""}</td>
        <td class="small">${esc(l.clone_type_reasoning || "")}<div class="muted">${esc(l.relationship_reasoning || "")}</div></td></tr>`).join("")}
      </tbody></table></div></div>` : "";
  const corr = p.corrections.length ? `<div class="card"><h3>Recorded corrections</h3><ul class="list">${p.corrections.map((c) => `<li><div><span class="badge">${esc(c.field)}</span> <s class="muted">${esc(c.course_label)}</s> → <b>${esc(c.new_label)}</b> <span class="muted small">(${esc(c.part)})</span><div class="reason">${esc(c.why)}</div></div></li>`).join("")}</ul></div>` : "";
  const others = p.other_datasets.length ? `<div class="card"><h3>Also in</h3><ul class="list">${p.other_datasets.map((o) => `<li><a href="#/pair?ds=${enc(o.ds)}&id=${enc(p.pair_id)}" class="small mono">${esc(o.ds.replace(REPO_PREFIX, ""))}</a><span class="sp"></span>${cloneBadge(o.clone_type)} ${relBadge(o.relationship)}</li>`).join("")}</ul></div>` : "";
  const fields = Object.entries(p.fields).filter(([k]) => !["clone_type", "relationship", "label_source", "pair_id", "manual_label"].includes(k));
  $app.innerHTML = `<div class="page" style="max-width:1500px">
    <div class="row" style="margin-bottom:12px"><a class="btn" href="#/data?ds=${enc(q.ds)}">← All pairs</a>
      <h1 style="margin:0 6px" class="mono">${esc(p.pair_id)}</h1><span class="muted small">${p.index + 1} of ${fmt(p.count)} · ${esc(q.ds.replace(REPO_PREFIX, ""))}</span><span class="sp"></span>
      <a class="btn" href="${go(p.pair_id).replace(/&view=plain/, "")}${plain ? "" : "&view=plain"}">${plain ? "Show diff" : "Hide diff"}</a>
      <a class="btn" ${p.prev ? `href="${go(p.prev)}"` : 'style="opacity:.4;pointer-events:none"'} title="Previous (←)">←</a><a class="btn" ${p.next ? `href="${go(p.next)}"` : 'style="opacity:.4;pointer-events:none"'} title="Next (→)">→</a></div>
    <div class="card" style="margin-bottom:14px"><div class="labelbox"><span class="muted small">Label</span>${cloneBadge(p.clone_type)}${relBadge(p.relationship)}${p.relationship ? `<span class="small muted">${esc(p.relationship)}</span>` : ""}
      ${p.label_source ? `<span class="badge">${esc(p.label_source)}</span>` : ""}${p.similarity != null ? `<span class="sp"></span><span class="muted small">similarity ${p.similarity.toFixed(4)}</span>` : ""}</div>
      ${fields.length ? `<dl class="meta-kv" style="margin-top:10px">${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd style="white-space:pre-wrap;word-break:normal">${esc(v)}</dd>`).join("")}</dl>` : ""}</div>
    <div class="pairhead"><div class="card"><h3>Left · ${esc(p.left.meta.function || "")}</h3>${meta(p.left.meta)}</div><div class="card"><h3>Right · ${esc(p.right.meta.function || "")}</h3>${meta(p.right.meta)}</div></div>
    ${plain ? "" : '<p class="muted small" style="margin:6px 0">Lines compared ignoring whitespace: <span class="badge" style="background:var(--del)">only left</span> <span class="badge" style="background:var(--add)">only right</span> <span class="badge" style="background:var(--chg)">changed</span></p>'}
    <div class="diff">${renderDiff(p.left.source, p.right.source, plain)}</div>
    <div class="grid g2" style="margin-top:14px">${corr}${others}</div>
    <div style="margin-top:14px">${llm}</div></div>`;
  document.onkeydown = (e) => {
    if (parseHash().section !== "pair" || ["INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
    if (e.key === "ArrowLeft" && p.prev) location.hash = go(p.prev);
    if (e.key === "ArrowRight" && p.next) location.hash = go(p.next);
  };
  window.scrollTo(0, 0);
}

/* ---------- Experiments ---------- */
async function viewExperiments(_, q) {
  const { runs, reports } = await api("runs");
  const expReadme = reports.find((r) => r.path.endsWith("experiments/README.md"));
  const rows = runs.flatMap((r) => r.scores.map((s) => ({ ...s, run: r })));
  const metric = (v) => `<div class="row" style="gap:8px;flex-wrap:nowrap"><span class="track" style="flex:1;height:8px;border-radius:5px;background:var(--panel2);min-width:60px;overflow:hidden"><span style="display:block;height:100%;width:${(v || 0) * 100}%;background:${v >= 0.97 ? "var(--good)" : v >= 0.9 ? "var(--accent)" : "var(--warn)"}"></span></span><b style="min-width:52px;text-align:right">${pct(v)}</b></div>`;
  const sel = q.run || (runs.find((r) => r.has_pairs) || {}).path;
  $app.innerHTML = `<div class="page"><h1>Experiments</h1><p class="muted">LLM labelling runs on fixed pair lists. Scores are read from each run's <span class="mono">run.json</span>.</p>
    <div class="tbl-wrap" style="margin-top:16px"><table><thead><tr><th>Started</th><th>Model</th><th>Setup</th><th>Prompts</th><th class="num">Pairs</th><th style="width:170px">Clone type acc.</th><th style="width:170px">Relationship acc.</th><th class="num">Macro F1 (C / R)</th><th class="num">Req./pair</th><th class="num">Median s</th><th class="num">Tokens in / out</th><th></th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td class="small">${esc((s.run.started || "").slice(0, 16).replace("T", " "))}</td><td>${esc(s.run.model)}</td><td><b>${esc(s.setup)}</b></td><td class="mono small">${esc(s.run.prompts)}</td>
      <td class="num">${fmt(s.pairs)}</td><td>${metric(s.clone_accuracy)}</td><td>${metric(s.relationship_accuracy)}</td>
      <td class="num">${s.clone_macro_f1 ?? "–"} / ${s.relationship_macro_f1 ?? "–"}</td><td class="num">${s.requests_per_pair ?? "–"}</td><td class="num">${s.median_seconds ?? "–"}</td>
      <td class="num small">${fmt(s.input_tokens)} / ${fmt(s.output_tokens)}</td><td>${s.run.readme ? `<a href="#/docs/${s.run.readme}">notes</a>` : ""}</td></tr>`).join("") || '<tr><td colspan="12" class="empty">No runs found under llm_labelling/results/.</td></tr>'}
    </tbody></table></div>
    <h2>Reports</h2><div class="grid g3">${reports.map((r) => `<a class="card" href="#/docs/${r.path}"><h3>${esc(r.title)}</h3><div class="muted small mono">${esc(r.path.split("/").pop())}</div></a>`).join("")}</div>
    <h2>Per-pair results</h2>
    <div class="row" style="margin-bottom:10px"><select id="runSel">${runs.filter((r) => r.has_pairs).map((r) => `<option value="${esc(r.path)}" ${r.path === sel ? "selected" : ""}>${esc(r.path.split("/").slice(-2).join(" / "))}</option>`).join("")}</select>
      <label class="small muted"><input type="checkbox" id="onlyMiss" ${q.miss === "1" ? "checked" : ""}> only disagreements</label><span class="sp"></span><span id="runInfo" class="muted small"></span></div>
    <div id="runPairs"><div class="loading">Loading…</div></div></div>`;
  const runSel = document.getElementById("runSel");
  if (runSel) runSel.onchange = () => (location.hash = `#/experiments?run=${enc(runSel.value)}${q.miss === "1" ? "&miss=1" : ""}`);
  document.getElementById("onlyMiss").onchange = (e) => (location.hash = `#/experiments?run=${enc(sel || "")}${e.target.checked ? "&miss=1" : ""}`);
  if (!sel) { document.getElementById("runPairs").innerHTML = '<div class="empty">No run with per-pair results.</div>'; return; }
  const { rows: pr } = await api("run_pairs", { path: sel });
  const setups = [...new Set(pr.flatMap((r) => Object.keys(r.setups)))];
  const miss = (r) => Object.values(r.setups).some((s) => s.matches && (!s.matches.clone_type || !s.matches.relationship));
  const shown = q.miss === "1" ? pr.filter(miss) : pr;
  document.getElementById("runInfo").textContent = `${shown.length} of ${pr.length} pairs · ${pr.filter(miss).length} with a disagreement`;
  const ok = (b) => (b == null ? "" : b ? '<span class="ok">✓</span>' : '<span class="no">✗</span>');
  document.getElementById("runPairs").innerHTML = `<div class="tbl-wrap" style="max-height:70vh"><table><thead><tr><th>Pair</th><th>Functions</th><th>Human</th>${setups.map((s) => `<th>${esc(s)}</th>`).join("")}</tr></thead><tbody>
    ${shown.map((r) => `<tr class="click" data-pair="${esc(r.pair_id)}"><td class="mono small">${esc(r.pair_id)}</td><td class="small">${esc(r.functions)}</td><td>${cloneBadge(r.human.clone_type)} ${relBadge(r.human.relationship)}</td>
      ${setups.map((s) => { const x = r.setups[s]; return x ? `<td>${cloneBadge(x.clone_type)}${ok(x.matches.clone_type)} ${relBadge(x.relationship)}${ok(x.matches.relationship)}</td>` : "<td></td>"; }).join("")}</tr>`).join("")}
    </tbody></table></div>`;
  document.querySelectorAll("#runPairs tr[data-pair]").forEach((tr) => (tr.onclick = () => openPairAnywhere(tr.dataset.pair)));
}

/* ---------- Pairing ---------- */
async function viewPairing(_, q) {
  const p = await api("pairing");
  const docs = (await api("docs")).docs.filter((d) => d.path.includes("docs/pairing/") || d.path.endsWith("pairing/README.md"));
  const tab = q.tab || "batches";
  const kv = (o) => `<dl class="meta-kv">${Object.entries(o || {}).filter(([, v]) => typeof v !== "object").map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  let body = "";
  if (tab === "batches") {
    body = p.batches.length ? `<div class="grid g2">${p.batches.map((b) => {
      const v = b.verification || {}, s = b.selection_summary || {};
      return `<div class="card"><div class="row"><h3 style="margin:0">${esc(b.name)}</h3>${v.status ? `<span class="badge ${v.status === "passed" ? "pill-ok" : "pill-no"}">verification ${esc(v.status)}</span>` : ""}<span class="sp"></span><a href="#/files/${b.path}" class="small">files</a></div>
        <div class="grid" style="grid-template-columns:repeat(3,1fr);margin:12px 0">${[["Selected", s.selected], ["Unique functions", v.unique_selected_functions], ["Token-identical", s.token_identical]].map(([l, x]) => `<div class="stat"><div class="v" style="font-size:20px">${fmt(x)}</div><div class="l">${l}</div></div>`).join("")}</div>
        ${v.source_counts ? `<h4 class="muted small" style="margin:8px 0 4px">By candidate source</h4>${bars(v.source_counts, { color: () => "var(--accent)" })}` : ""}
        ${s.realized_strata ? `<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Strata (${Object.keys(s.realized_strata).length})</summary><div style="margin-top:8px">${bars(s.realized_strata, { color: () => "var(--t3)" })}</div></details>` : ""}
        <details style="margin-top:8px"><summary class="small muted" style="cursor:pointer">Reuse limits & checks</summary><div style="margin-top:8px">${kv(s)}${v.independent_score_checks ? `<div class="small" style="margin-top:6px">${Object.entries(v.independent_score_checks).map(([k, c]) => `<div><span class="mono">${esc(k)}</span>: ${fmt(c.checked)} checked, max error ${c.maximum_absolute_error != null ? Number(c.maximum_absolute_error).toExponential(1) : "–"}</div>`).join("")}</div>` : ""}</div></details>
        <div class="row" style="margin-top:10px">${b.files.includes("tasks.unlabeled.json") ? `<a class="btn" href="#/data?ds=${enc(b.path + "/tasks.unlabeled.json")}">Browse pairs</a>` : ""}${p.dashboards.find((d) => d.name === b.name) ? `<a class="btn" href="#/pairing?tab=dash&d=${enc(b.name)}">Score dashboard</a>` : ""}</div></div>`;
    }).join("")}</div>` : '<div class="empty">No batches under reports/. Generate them with <span class="mono">pairing/build_dataset.py</span>.</div>';
    if (p.registry) body += `<h2>Batch registry</h2><div class="card">${kv(p.registry.summary)}<a class="small" href="#/files/${p.registry.path}">open</a></div>`;
  } else if (tab === "dash") {
    const d = p.dashboards.find((x) => x.name === q.d) || p.dashboards[0];
    body = d ? `<div class="row" style="margin-bottom:10px">${p.dashboards.map((x) => `<a class="btn" style="${x === d ? "border-color:var(--accent);color:var(--accent)" : ""}" href="#/pairing?tab=dash&d=${enc(x.name)}">${esc(x.name)}</a>`).join("")}<span class="sp"></span><a href="raw/${d.path}" target="_blank" class="small" rel="noopener">Open in a new tab</a></div><iframe class="dash" src="raw/${d.path}"></iframe>` : '<div class="empty">No dashboards rendered yet.</div>';
  } else if (tab === "candidates") {
    body = p.derived_stats.length ? `<div class="grid g2">${p.derived_stats.map((s) => {
      const d = s.data;
      const bands = d.pairs_per_score_band ? `<h4 class="muted small" style="margin:10px 0 4px">Pairs per score band</h4>${bars(d.pairs_per_score_band, { order: Object.keys(d.pairs_per_score_band), color: () => "var(--t3)" })}` : "";
      const tiers = ["T1", "T2"].filter((t) => d[t]).map((t) => `<h4 class="muted small" style="margin:10px 0 4px">${t} hash buckets</h4>${kv(d[t])}`).join("");
      const counts = d.counts ? `<h4 class="muted small" style="margin:10px 0 4px">Function extraction</h4>${bars(d.counts, { color: () => "var(--accent)" })}` : "";
      const lc = d.labelled_check ? `<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Recall check against course labels</summary>${Object.entries(d.labelled_check).map(([k, v]) => `<h4 class="small" style="margin:8px 0 4px">${esc(k)}</h4>${bars(v, { color: () => "var(--t1)" })}`).join("")}</details>` : "";
      return `<div class="card"><div class="row"><h3 style="margin:0">${esc(s.path.split("/").slice(-2).join("/"))}</h3><span class="sp"></span><a class="small" href="#/files/${s.path}">json</a></div>${kv(d)}${counts}${tiers}${bands}${lc}</div>`;
    }).join("")}</div>` : '<div class="empty">No stats.json found in a derived/ folder.</div>';
  } else if (tab === "policies") {
    body = `<ul class="list card">${p.policies.map((x) => `<li><a href="#/files/${x.path}">${esc(x.name)}</a><span class="muted small mono">${esc(x.path)}</span></li>`).join("")}</ul>`;
  }
  $app.innerHTML = `<div class="page"><h1>Pairing pipeline</h1><p class="muted">From the function catalogue to candidate pairs, scored and sampled into Label Studio batches.</p>
    <div class="row" style="margin-top:10px">${docs.map((d) => `<a class="btn" href="#/docs/${d.path}">${esc(d.title)}</a>`).join("")}</div>
    <div class="tabs">${[["batches", "Batches"], ["dash", "Score dashboards"], ["candidates", "Candidate statistics"], ["policies", "Sampling policies"]].map(([k, l]) => `<a href="#/pairing?tab=${k}" class="${tab === k ? "on" : ""}">${l}</a>`).join("")}</div>${body}</div>`;
}

/* ---------- Course: shared ---------- */
const KIND_LABEL = { lecture: "Lectures", sheet: "Exercise sheets", solution: "Solutions", tutorial: "Tutorial slides", exam: "Past exams", other: "Other" };
const STATUS_LABEL = { done: "Done", active: "In progress", todo: "Not started" };
const LEVEL_LABEL = { "warm-up": "Warm-up", exam: "Exam level", challenge: "Challenge" };
const TYPE_LABEL = { sheet: "From an exercise sheet", exam: "From an old exam", new: "New exercise" };
const pdfHref = (path, page) => `#/materials/${path}${page ? "?page=" + enc(page) : ""}`;
const missing = (x) => (x && !x.exists ? ' <span class="badge pill-warn" title="This file was not found">missing</span>' : "");

/* Solved exercises and spaced repetition progress, synced via progress.json and cached in localStorage. */
let PROGRESS = {
  solved: new Set(),
  reviews: {}
};

const progressKey = () => `taskdashboard:${MOD?.id || "default"}:progress`;
const solvedKey = () => `taskdashboard:${MOD?.id || "default"}:solved`;

function initProgressFromCache() {
  try {
    const raw = localStorage.getItem(progressKey());
    if (raw) {
      const data = JSON.parse(raw);
      PROGRESS.solved = new Set(data.solved || []);
      PROGRESS.reviews = data.reviews || {};
    } else {
      const legacy = localStorage.getItem(solvedKey());
      if (legacy) PROGRESS.solved = new Set(JSON.parse(legacy) || []);
    }
  } catch (e) {}
}

async function fetchAndSyncProgress() {
  if (!MOD) return;
  initProgressFromCache();
  try {
    const data = await api("progress", {}, { fresh: true });
    if (data && Array.isArray(data.solved)) {
      const serverSolved = new Set(data.solved);
      const serverReviews = data.reviews || {};
      let changed = false;

      PROGRESS.solved.forEach(k => {
        if (!serverSolved.has(k)) {
          serverSolved.add(k);
          changed = true;
        }
      });

      Object.keys(PROGRESS.reviews).forEach(k => {
        const localRev = PROGRESS.reviews[k];
        const serverRev = serverReviews[k];
        if (!serverRev || (localRev.last_reviewed && localRev.last_reviewed > (serverRev.last_reviewed || ""))) {
          serverReviews[k] = localRev;
          changed = true;
        }
      });

      PROGRESS.solved = serverSolved;
      PROGRESS.reviews = serverReviews;
      saveProgressToLocal();

      if (changed) {
        await postProgressToServer({
          action: "sync",
          solved: [...PROGRESS.solved],
          reviews: PROGRESS.reviews
        });
      }
    }
  } catch (e) {}
}

function saveProgressToLocal() {
  try {
    localStorage.setItem(progressKey(), JSON.stringify({
      solved: [...PROGRESS.solved],
      reviews: PROGRESS.reviews
    }));
    localStorage.setItem(solvedKey(), JSON.stringify([...PROGRESS.solved]));
  } catch (e) {}
}

async function postProgressToServer(payload) {
  if (!MOD) return;
  try {
    await fetch(MOD ? `/${MOD.id}/api/progress` : "api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
      body: JSON.stringify(payload)
    });
  } catch (e) {}
}

function loadSolved() {
  return PROGRESS.solved;
}

function saveSolved(set) {
  PROGRESS.solved = set;
  saveProgressToLocal();
  postProgressToServer({ action: "save", solved: [...set] });
}

async function markSolved(key) {
  PROGRESS.solved.add(key);
  saveProgressToLocal();
  await postProgressToServer({ action: "solve", solved: [key] });
}

async function markUnsolved(key) {
  PROGRESS.solved.delete(key);
  delete PROGRESS.reviews[key];
  saveProgressToLocal();
  await postProgressToServer({ action: "unsolve", unsolve_key: key });
}

function getLocalDateStr(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function calculateNextReview(key, level) {
  const normLevel = (level === "medium" || level === "med") ? "med" : level;
  const intervals = { hard: 1, med: 3, easy: 7 };
  const prevReview = PROGRESS.reviews[key];
  let days = intervals[normLevel] || 3;
  let reps = (prevReview?.repetitions || 0) + 1;

  if (prevReview && normLevel === "easy") {
    days = Math.min(60, Math.round((prevReview.interval_days || 7) * 2));
  } else if (prevReview && normLevel === "hard") {
    days = 1;
    reps = 1;
  }

  const now = new Date();
  const dueDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const dueStr = getLocalDateStr(dueDate);

  return {
    level: normLevel,
    rating: normLevel,
    interval_days: days,
    last_reviewed: now.toISOString(),
    due_date: dueStr,
    repetitions: reps
  };
}

async function saveReviewRating(key, level) {
  const review = calculateNextReview(key, level);
  PROGRESS.solved.add(key);
  PROGRESS.reviews[key] = review;
  saveProgressToLocal();
  await postProgressToServer({
    action: "review",
    solved: [key],
    reviews: { [key]: review }
  });
  return review;
}

function isExerciseDue(key) {
  const rev = PROGRESS.reviews[key];
  if (!rev || !rev.due_date) return false;
  const today = getLocalDateStr();
  return rev.due_date <= today;
}

function formatDueRelative(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = dateStr.split("-").map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((target - today) / 86400000);
  if (diffDays < 0) return `${Math.abs(diffDays)}d overdue`;
  if (diffDays === 0) return "Due today";
  if (diffDays === 1) return "Due tomorrow";
  return `Due in ${diffDays}d`;
}

function getDueExercises(c) {
  const list = [];
  const today = getLocalDateStr();
  for (const t of c.topics || []) {
    for (const ex of t.exercises?.items || []) {
      const key = exKey(t.id, ex.num);
      const rev = PROGRESS.reviews[key];
      if (rev && rev.due_date && rev.due_date <= today && PROGRESS.solved.has(key)) {
        list.push({ topic: t, item: ex, review: rev });
      }
    }
  }
  return list;
}

const exKey = (topicId, num) => `${topicId}:${num}`;
const exNums = (t) => (t.exercises && t.exercises.items ? t.exercises.items.map((x) => x.num) : []);
const solvedIn = (t, solved) => exNums(t).filter((n) => solved.has(exKey(t.id, n))).length;

/* The first unsolved exercise: topics in progress first, then not started, then done. */
function nextExercise(c, solved) {
  const rank = { active: 0, todo: 1, done: 2 };
  const order = [...c.topics].sort((a, b) => rank[a.status] - rank[b.status]);
  for (const t of order) {
    const item = (t.exercises?.items || []).find((x) => !solved.has(exKey(t.id, x.num)));
    if (item) return { topic: t, item };
  }
  return null;
}

function daysUntil(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d)) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((d - today) / 86400000);
}

/* One line of Markdown (with maths) without the surrounding <p>. */
function renderInline(text) {
  return renderMarkdown(text, "").replace(/^\s*<p>([\s\S]*)<\/p>\s*$/, "$1");
}

/* ---------- Course: study plan ---------- */
async function viewCourse(_, q = {}) {
  const c = await api("course");
  await fetchAndSyncProgress();
  const solved = loadSolved();
  const next = nextExercise(c, solved);
  const dueList = getDueExercises(c);
  const totalEx = c.topics.reduce((s, t) => s + exNums(t).length, 0);
  const doneEx = c.topics.reduce((s, t) => s + solvedIn(t, solved), 0);
  const days = c.exam_date ? daysUntil(c.exam_date) : null;
  const examLine = days == null ? "" : days > 0 ? ` The exam is in ${days} days.` : days === 0 ? " The exam is today." : "";
  const byKind = {};
  for (const m of c.materials) (byKind[m.kind] = byKind[m.kind] || []).push(m);

  let srQueueHtml = "";
  if (dueList.length > 0) {
    srQueueHtml = `<div class="card sr-queue-card">
      <div class="sr-queue-head">
        <div class="row" style="gap:10px;align-items:center">
          <span class="sr-icon" aria-hidden="true">⏰</span>
          <div>
            <h3 style="margin:0 0 2px">Spaced Repetition: ${dueList.length} ${dueList.length === 1 ? "exercise" : "exercises"} due for review today</h3>
            <p class="muted small" style="margin:0">Scheduled based on your confidence ratings to reinforce long-term memory.</p>
          </div>
        </div>
        <a class="btn primary" href="#/practice/${enc(dueList[0].topic.id)}/${enc(dueList[0].item.num)}">Start today's review (${dueList.length}) →</a>
      </div>
      <div class="sr-queue-items">
        ${dueList.map(item => `
          <a class="sr-queue-chip sr-${item.review.level}" href="#/practice/${enc(item.topic.id)}/${enc(item.item.num)}">
            <span class="sr-chip-num">${esc(item.item.num)}</span>
            <span class="sr-chip-title">${esc(item.item.title)}</span>
            <span class="badge ${item.review.due_date < getLocalDateStr() ? 'pill-no' : 'pill-warn'}">${formatDueRelative(item.review.due_date)}</span>
          </a>
        `).join("")}
      </div>
    </div>`;
  }

  let nextBlock;
  if (c.error) nextBlock = `<div class="next" style="border-left-color:var(--red)"><div class="what"><b class="no">The study plan could not be read</b>${esc(c.error)}. Fix <code>course.json</code> in ${esc(MOD.root)} and reload.</div></div>`;
  else if (!totalEx) nextBlock = `<div class="next"><div class="what"><b>No exercises yet</b>Add exercise files and list them under <code>exercises</code> in <code>course.json</code>.</div></div>`;
  else if (!next) nextBlock = `<div class="next" style="border-left-color:var(--green)"><div class="what"><b>All ${totalEx} exercises solved</b>Go back over the exam traps, or redo the exercises you found hardest.</div><a class="btn" href="#/practice">Open practice</a></div>`;
  else nextBlock = `<div class="next"><div class="what"><span class="muted">Next up in topic ${esc(next.topic.id)}, ${esc(next.topic.title)}</span><b>${esc(next.item.num)} ${esc(next.item.title)}</b></div>
      <a class="btn primary" href="#/practice/${enc(next.topic.id)}/${enc(next.item.num)}">Continue practising</a></div>`;

  const topic = (t, i) => {
    const n = exNums(t).length, s = solvedIn(t, solved);
    const lesson = t.notes.map((x) => `<a href="#/docs/${x.path}">Lesson: ${esc(x.title.replace(/^Topic \d+:\s*/, ""))}</a>${missing(x)}`).join("");
    return `<li class="${t.status} ${topicClass(c, t)}" id="topic-${esc(t.id)}">
      <span class="n tchip" aria-hidden="true">${i + 1}</span>
      <div>
        <h3 class="t">${n ? `<a href="#/practice/${enc(t.id)}">${esc(t.title)}</a>` : esc(t.title)}</h3>
        ${t.goal ? `<p class="goal">${renderInline(t.goal)}</p>` : ""}
        <div class="links">
          ${n ? `<a href="#/practice/${enc(t.id)}">Practise ${n} exercises</a>` : t.exercises ? `<span class="muted">Exercises not written yet</span>` : ""}
          ${lesson}
          ${t.lecture ? `<a href="${pdfHref(t.lecture.path)}">Lecture slides</a>${missing(t.lecture)}` : ""}
        </div>
        ${t.focus.length ? `<details ${t.status === "active" ? "open" : ""}><summary>What the exam asks</summary><ul class="focus">${t.focus.map((f) => `<li>${renderInline(f)}</li>`).join("")}</ul></details>` : ""}
        ${t.tasks.length ? `<details><summary>Sheets and exam tasks (${t.tasks.length})</summary><ul class="list">${t.tasks.map((x) => `<li><a href="${pdfHref(x.path, x.page)}">${esc(x.label)}</a>${missing(x)}<span class="sp"></span>${x.page ? `<span class="muted small">page ${esc(x.page)}</span>` : ""}</li>`).join("")}</ul></details>` : ""}
      </div>
      <div class="side-info"><div class="status ${t.status}">${STATUS_LABEL[t.status]}</div>${n ? `<div class="count">${s} of ${n} solved</div>` : ""}</div>
    </li>`;
  };

  $app.innerHTML = `<div class="page">
    <h1>${esc(c.title)}</h1>
    <p class="lead">${totalEx ? `${doneEx} of ${totalEx} exercises solved.` : ""} ${c.progress.done} of ${c.progress.total} topics done.${examLine}</p>
    ${nextBlock}
    ${srQueueHtml}
    <div class="study-tools-strip">
      <a href="#/mock" class="tool-banner-card card">
        <span class="tool-banner-icon" aria-hidden="true">📝</span>
        <div>
          <b>Mock Exam Simulator</b>
          <span class="muted small">Timed exam conditions with AI tutor grading</span>
        </div>
      </a>
      <a href="#/formulas" class="tool-banner-card card">
        <span class="tool-banner-icon" aria-hidden="true">📐</span>
        <div>
          <b>Formulas &amp; Notation</b>
          <span class="muted small">Core ML1 equations, symbols &amp; exam traps</span>
        </div>
      </a>
      <a href="#/playground" class="tool-banner-card card">
        <span class="tool-banner-icon" aria-hidden="true">🧪</span>
        <div>
          <b>2D Visual Playground</b>
          <span class="muted small">Interactive classifiers &amp; decision boundaries</span>
        </div>
      </a>
    </div>
    <h2>Study plan</h2>
    ${c.topics.length ? `<ol class="plan">${c.topics.map(topic).join("")}</ol>`
      : `<p class="muted">No topics yet. Add a <code>topics</code> list to <code>course.json</code> in ${esc(MOD.root)}; the TaskDashboard README shows the format.</p>`}
    <div class="quiet-grid">
      <section><h2>Materials</h2><ul class="list">${Object.keys(KIND_LABEL).filter((k) => byKind[k]).map((k) => `<li><a href="#/materials?kind=${k}">${KIND_LABEL[k]}</a><span class="sp"></span><span class="muted small">${byKind[k].length}</span></li>`).join("") || '<li class="muted">No PDFs found.</li>'}</ul></section>
      <section><h2>Recent notes</h2><ul class="list">${c.notes.filter((n) => !n.path.startsWith("exercises/")).sort((a, b) => b.mtime - a.mtime).slice(0, 6).map((n) => `<li><a href="#/docs/${n.path}">${esc(n.title)}</a><span class="sp"></span><span class="muted small">${ago(n.mtime)}</span></li>`).join("") || '<li class="muted">No notes yet.</li>'}</ul></section>
    </div></div>`;
  if (q.t) document.getElementById("topic-" + q.t)?.scrollIntoView({ block: "center" });
}

/* ---------- Course: practice, one exercise at a time ---------- */
/* The solution only ever appears after a click on a "Show solution" button. Reloading or sharing a link restores
   the hints you opened, never the solution. After the last hint, "I'm still stuck" first offers related material. */
const railKey = () => `taskdashboard:${MOD.id}:rail`;
function loadPref(key, fallback) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }
function savePref(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked */ } }
const topicClass = (c, t) => `c${(c.topics.indexOf(t) % 6) + 1}`;

function relatedHref(r) {
  if (r.exercise) return `#/practice/${enc(r.topic)}/${enc(r.exercise)}`;
  if (!r.path) return r.url || "#";
  if (/\.md$/i.test(r.path)) return `#/docs/${r.path}${r.anchor ? "?a=" + enc(r.anchor) : ""}`;
  if (/\.pdf$/i.test(r.path)) return pdfHref(r.path, r.page);
  return `#/files/${r.path}`;
}
function relatedKind(r) {
  if (r.exercise) return "Exercise";
  const p = (r.path || "").toLowerCase();
  if (p.endsWith(".md")) return "Lesson";
  if (/lecture/.test(p)) return "Lecture";
  if (/tutorial|exercise_/.test(p)) return "Tutorial";
  if (/sheet/.test(p)) return "Sheet";
  return "Material";
}

/* Everything that can get you unstuck: the exercise's own links first, then the topic's lesson and slides. */
function relatedFor(ex, topic) {
  const out = [...(ex.related || [])];
  const has = (path) => out.some((r) => r.path === path);
  for (const n of topic.notes) if (n.exists && !has(n.path)) out.push({ label: `Lesson: ${n.title.replace(/^Topic \d+:\s*/, "")}`, path: n.path, exists: true });
  if (topic.lecture && topic.lecture.exists && !has(topic.lecture.path)) out.push({ label: `Lecture slides for topic ${topic.id}`, path: topic.lecture.path, exists: true });
  return out;
}
const relatedList = (items) => `<ul>${items.map((r) => `<li><a href="${relatedHref(r)}">${esc(r.label)}</a><span class="kind">${relatedKind(r)}</span>${r.exists === false ? missing(r) : ""}</li>`).join("")}</ul>`;

function isStrictMultipleChoice(taskText, ex) {
  if (!ex) return false;
  const title = (ex.title || "").toLowerCase();
  const text = (taskText || "").toLowerCase();
  const type = ((ex.meta && ex.meta.type) || "").toLowerCase();
  if (type === "mc" || title.includes("multiple choice") || title.startsWith("mc:") || title.includes(" mc ")) return true;
  if (/only one answer is correct|exactly one answer is correct|which of the following|mark the correct/i.test(text)) return true;
  return false;
}

function isMultipleChoiceTask(taskText, ex) {
  if (!ex) return false;
  const num = String(ex.num || "").trim();
  if (num === "1.1" || num === "1.2") return true;
  return isStrictMultipleChoice(taskText, ex);
}

function cleanOptionText(text) {
  if (!text) return "";
  let s = text.trim();
  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(/^\s*(?:\*\*|<strong>|<b>)?(?:\([a-zA-Z0-9]\)|[a-zA-Z0-9][.)])(?:\*\*|<\/strong>|<\/b>)?[:.]?\s*/, "").trim();
  }
  return s;
}

function parseMultipleChoice(taskText, ex) {
  if (!taskText || !isMultipleChoiceTask(taskText, ex)) return null;
  const lines = taskText.trim().split("\n");
  let listStart = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l) continue;
    if (/^[-*]\s+/.test(l) || /^[A-D]\.\s+/.test(l) || /^\([a-dA-D]\)\s+/.test(l)) {
      listStart = i;
    } else {
      break;
    }
  }
  if (listStart === -1) return null;

  const promptLines = lines.slice(0, listStart);
  const optionLines = lines.slice(listStart);
  const options = [];
  let cur = null;
  for (const line of optionLines) {
    const m = line.match(/^[-*]\s+(.*)$/) || line.match(/^([A-D]\.|\([a-dA-D]\))\s+(.*)$/);
    if (m) {
      if (cur) options.push(cur);
      cur = m[m.length - 1];
    } else if (cur && line.trim()) {
      cur += "\n" + line;
    }
  }
  if (cur) options.push(cur);
  if (options.length < 2) return null;

  return {
    prompt: promptLines.join("\n").trim(),
    options: options.map((o) => cleanOptionText(o.trim()))
  };
}

function findCorrectOption(options, solutionSections) {
  if (!options || !options.length || !solutionSections || !solutionSections.length) return -1;
  const solText = solutionSections.map((s) => s.md || "").join("\n");
  const ansMatch = solText.match(/\*\*Answer:\*\*\s*([^\n]+)/i) || solText.match(/Answer:\s*([^\n]+)/i);
  const ansLine = ansMatch ? ansMatch[1].trim() : solText;

  const normalize = (t) => t.toLowerCase().replace(/\$+/g, "").replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  const normAns = normalize(ansLine);

  for (let i = 0; i < options.length; i++) {
    const letter = String.fromCharCode(65 + i).toLowerCase();
    const optPrefixMatch = options[i].match(/^[-*]?\s*(\([a-zA-Z]\)|[a-zA-Z]\.)\s*(.*)$/);
    const letterToCheck = optPrefixMatch ? optPrefixMatch[1].replace(/[().]/g, "").trim().toLowerCase() : letter;
    if (new RegExp(`(\\boption\\s+|\\bpart\\s*\\(?|\\()${letterToCheck}(\\)|\\b|\\.)`, "i").test(ansLine)) {
      return i;
    }
  }

  for (let i = 0; i < options.length; i++) {
    const cleanOpt = normalize(options[i].replace(/^[-*]?\s*(\([a-zA-Z]\)|[a-zA-Z]\.)\s*/, ""));
    if (cleanOpt.length > 5) {
      if (normAns.includes(cleanOpt) || cleanOpt.includes(normAns)) {
        return i;
      }
    }
  }

  let bestIdx = -1, bestScore = 0;
  for (let i = 0; i < options.length; i++) {
    const cleanOpt = normalize(options[i].replace(/^[-*]?\s*(\([a-zA-Z]\)|[a-zA-Z]\.)\s*/, ""));
    const words = cleanOpt.split(" ").filter((w) => w.length > 3);
    if (!words.length) continue;
    let matches = 0;
    for (const w of words) {
      if (normAns.includes(w)) matches++;
    }
    const score = matches / words.length;
    if (score > bestScore && score >= 0.4) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

async function viewPractice(rest, q) {
  await fetchAndSyncProgress();
  const c = await api("course");
  const solved = loadSolved();
  const [tid, num] = rest.split("/").map((s) => s || "");
  if (!tid) {  // no topic chosen: go to the next unsolved exercise, else the first topic
    const nx = nextExercise(c, solved);
    const t = nx ? nx.topic : c.topics.find((x) => exNums(x).length) || c.topics[0];
    if (!t) { $app.innerHTML = `<div class="page"><h1>Practice</h1><p class="muted">No topics yet. Add them to <code>course.json</code>.</p></div>`; return; }
    location.replace(`#/practice/${enc(t.id)}${nx && nx.topic === t ? "/" + enc(nx.item.num) : ""}`);
    return;
  }
  const topic = c.topics.find((t) => t.id === tid);
  if (!topic) { location.replace("#/practice"); return; }
  const data = await api("exercises", { topic: topic.id });
  const list = data.exercises || [];
  if (list.length && !num) {
    const first = list.find((e) => !solved.has(exKey(topic.id, e.num))) || list[0];
    location.replace(`#/practice/${enc(topic.id)}/${enc(first.num)}`);
    return;
  }
  const idx = Math.max(0, list.findIndex((e) => e.num === num));
  const ex = list[idx];
  const tc = topicClass(c, topic);

  // side list: every topic folds open and shut (the current one too); the whole list can be hidden
  const railOpen = loadPref(railKey(), {});
  const railHidden = loadPref(railKey() + ":hidden", false);
  const rail = `<nav class="rail" aria-label="Topics and exercises">
    <div class="rail-scroll">
      <div class="rail-head"><button class="icon-btn" id="railToggle" aria-expanded="${!railHidden}" aria-controls="railBody" title="${railHidden ? "Show the exercise list" : "Hide the exercise list"}" aria-label="${railHidden ? "Show the exercise list" : "Hide the exercise list"}">${railHidden ? "»" : "«"}</button><span class="lbl">Topics and exercises</span></div>
      <div id="railBody">${c.topics.map((t) => {
        const items = t.exercises?.items || [];
        const open = railOpen[t.id] ?? (t.id === topic.id);
        return `<details class="${topicClass(c, t)}" data-topic="${esc(t.id)}" ${open ? "open" : ""}>
          <summary><span class="tchip">${esc(t.id)}</span><span class="name">${esc(t.title)}</span><span class="c">${items.length ? `${solvedIn(t, solved)}/${items.length}` : "–"}</span></summary>
          ${items.length ? `<ol>${items.map((e) => {
            const eKey = exKey(t.id, e.num);
            const on = t.id === topic.id && ex && e.num === ex.num;
            const done = solved.has(eKey);
            const due = isExerciseDue(eKey);
            return `<li><a href="#/practice/${enc(t.id)}/${enc(e.num)}" title="${esc(e.num + " " + e.title)}" class="${on ? "on" : ""}" ${on ? 'aria-current="page"' : ""}>
            <span class="tick">${done ? '<span aria-hidden="true">✓</span><span class="sr">Solved:</span>' : ""}${due ? '<span class="due-tick" title="Due for spaced repetition review today">⏰</span>' : ""}</span><span class="num">${esc(e.num)}</span><span class="tt">${esc(e.title)}</span></a></li>`;
          }).join("")}</ol>`
            : `<p class="muted small" style="margin:4px 10px 8px 36px">No exercises yet.</p>`}
        </details>`;
      }).join("")}</div>
    </div>
    <div class="resizer" data-resize="rail" title="Drag to resize exercise list (double-click to reset)"></div>
  </nav>`;

  const mobilePick = `<div class="row mobile-only" style="margin-bottom:16px">
      <select id="topicSel" aria-label="Topic" style="flex:1;min-width:0">${c.topics.map((t) => `<option value="${esc(t.id)}" ${t.id === topic.id ? "selected" : ""}>${esc(t.id)}. ${esc(t.title)}</option>`).join("")}</select>
      ${list.length ? `<select id="exSel" aria-label="Exercise">${list.map((e) => `<option value="${esc(e.num)}" ${ex && e.num === ex.num ? "selected" : ""}>${solved.has(exKey(topic.id, e.num)) ? "✓ " : ""}${esc(e.num)}</option>`).join("")}</select>` : ""}
    </div>`;
  const topicLine = `<div class="topic-line"><a href="#/?t=${enc(topic.id)}"><span class="tchip">${esc(topic.id)}</span>${esc(topic.title)}</a><span class="sp"></span>
      ${list.length ? `<span>${solvedIn(topic, solved)} of ${list.length} solved</span>` : ""}
      ${MOD.notes ? notesToggle() : ""}</div>`;
  const shell = (inner) => `<div class="practice ${railHidden ? "rail-hidden" : ""} ${notesHidden() ? "notes-hidden" : ""}">${rail}<section class="sheet ${tc}" aria-labelledby="exTitle">${mobilePick}${topicLine}${inner}</section>${MOD.notes ? notesAside() : ""}</div>`;

  if (!ex) {
    const why = !topic.exercises ? `This topic has no exercise file yet. Add <code>"exercises": "exercises/&lt;file&gt;.md"</code> to the topic in <code>course.json</code>.`
      : !data.exists ? `The exercise file <code>${esc(data.path)}</code> was not found in ${esc(MOD.root)}. Create it or fix the path in <code>course.json</code>.`
      : `The file <code>${esc(data.path)}</code> has no exercises yet. Each exercise starts with a heading like <code>## ${esc(topic.id)}.1 Title</code>.`;
    $app.innerHTML = shell(`<h1 id="exTitle">No exercises yet</h1><p>${why}</p>
      ${topic.notes[0] ? `<p><a class="btn" href="#/docs/${topic.notes[0].path}">Read the lesson instead</a></p>` : ""}`);
    wireRail(topic);
    return;
  }

  const key = exKey(topic.id, ex.num);
  const hints = ex.sections.filter((s) => s.kind === "hint");
  const after = ex.sections.filter((s) => s.kind !== "hint");  // solution and exam trap
  let shown = Math.min(hints.length, Math.max(0, parseInt(q.r || "0", 10) || 0));  // a link never opens the solution
  let solutionShown = false, pausing = false;
  const started = Date.now();
  const related = relatedFor(ex, topic);
  const src = ex.meta.source;
  const meta = [
    LEVEL_LABEL[ex.meta.level] ? `<span>${LEVEL_LABEL[ex.meta.level]}</span>` : "",
    TYPE_LABEL[ex.meta.type] ? `<span>${TYPE_LABEL[ex.meta.type]}</span>` : "",
    ex.meta.points ? `<span>${esc(ex.meta.points)} points</span>` : "",
    src && src.path ? `<a href="${pdfHref(src.path, src.page)}">${esc(src.label)}${src.page ? `, page ${esc(src.page)}` : ""}</a>${missing(src)}` : "",
  ].filter(Boolean).join("");
  const base = data.path;

  const mc = parseMultipleChoice(ex.task, ex);
  const strictMC = isStrictMultipleChoice(ex.task, ex);
  const mcKey = `taskdashboard:mc:${MOD.id}:${topic.id}:${ex.num}`;
  let selectedOption = loadPref(mcKey, null);
  const correctIdx = (mc && strictMC) ? findCorrectOption(mc.options, after) : -1;
  const reasoningDraftKey = `taskdashboard:reasoning:${MOD.id}:${topic.id}:${ex.num}`;
  let draftReasoning = loadPref(reasoningDraftKey, "");

  activeTaskContext = {
    task_id: ex.num,
    task_title: ex.title,
    task_text: ex.task,
    task_solution: after.length ? after.map((s) => `### ${s.title}\n${s.md}`).join("\n\n") : "",
    topic_id: topic.id,
    topic_title: topic.title
  };

  const getMetaHtml = () => {
    const isSolved = loadSolved().has(key);
    const curRev = PROGRESS.reviews[key];
    const isDue = isExerciseDue(key);
    let revBadge = "";
    if (curRev) {
      const lvl = curRev.rating || curRev.level || "med";
      const dueStr = formatDueRelative(curRev.due_date);
      revBadge = `<span class="badge sr-level-badge sr-${lvl}" title="Next review: ${curRev.due_date || 'N/A'}, Interval: ${curRev.interval_days || 1}d">Repetition ${curRev.repetitions || 1} (${lvl.toUpperCase()}) • ${dueStr}</span>`;
    }
    const dueBadge = isDue ? `<span class="badge pill-warn sr-due-badge" title="Due for spaced repetition review today">⏰ Due for review</span>` : "";
    const solvedBadge = isSolved ? `<span class="solved-mark">✓ Solved</span>` : "";
    return `${meta}${solvedBadge}${dueBadge}${revBadge}`;
  };

  $app.innerHTML = shell(`
    <div class="ex-head"><h1 id="exTitle"><span class="exnum">${esc(ex.num)}</span>${esc(ex.title)}</h1></div>
    <div class="ex-meta" id="exMeta">${getMetaHtml()}</div>
    <div id="taskArea"></div>
    ${related.length ? `<section class="related" aria-labelledby="relTitle"><h2 id="relTitle">Stuck? Look here before the hints</h2>${relatedList(related)}</section>` : ""}
    <div id="revealed" aria-live="polite"></div>
    <div class="actions" id="actions"></div>`);

  const prev = list[idx - 1], nxt = list[idx + 1];
  const go = (e) => `#/practice/${enc(topic.id)}/${enc(e.num)}`;
  const nextTopic = c.topics[c.topics.indexOf(topic) + 1];
  const block = (s, fresh) => `<div class="reveal ${s.kind} ${fresh ? "reveal-in" : ""}" tabindex="-1"><div class="label">${esc(s.title)}</div><div class="md">${renderMarkdown(s.md, base)}</div></div>`;

  function draw(freshFrom = Infinity) {
    const isSolved = loadSolved().has(key);
    const minutes = Math.max(1, Math.round((Date.now() - started) / 60000));

    const taskArea = document.getElementById("taskArea");
    if (taskArea) {
      const reasoningHtml = `
        <div class="reasoning-box" id="reasoningBox">
          <div class="reasoning-box-head">
            <div class="reasoning-title-group">
              <span class="reasoning-title">💬 Explain Your Thought Process:</span>
              <span class="reasoning-hint">Why did you make this choice or take this step? Type or speak your reasoning—the local AI tutor will evaluate where your intuition is right and point out any traps.</span>
            </div>
            <button type="button" class="btn quiet small voice-btn" id="reasoningVoiceBtn" title="Speak your reasoning aloud (Voice to text)">
              <span class="voice-icon">🎙️</span> <span class="voice-label">Dictate</span>
            </button>
          </div>
          <textarea class="reasoning-textarea" id="reasoningInput" placeholder="${mc && selectedOption !== null ? `Why did you select option (${String.fromCharCode(65 + selectedOption)})? Explain your intuition in your own words...` : "Explain your reasoning or thought process for this problem... (Click 🎙️ Dictate to speak)"}" rows="2" spellcheck="true">${esc(draftReasoning)}</textarea>
          <div class="reasoning-box-foot">
            <div class="reasoning-sel-badge" id="reasoningSelBadge">
              ${mc ? (selectedOption !== null ? `Selected: <b>Option (${String.fromCharCode(65 + selectedOption)})</b>` : "<span>Tip: Select an option above</span>") : `<span>Task: <b>${esc(ex.num)}</b></span>`}
            </div>
            <button type="button" class="btn primary reasoning-submit-btn" id="critiqueBtn" title="Analyze your reasoning with the local AI tutor">
              ✦ Critique My Thought Process
            </button>
          </div>
        </div>
      `;

      if (mc) {
        taskArea.innerHTML = `
          <div class="task-card">
            <div class="task-prompt md">${renderMarkdown(mc.prompt, base)}</div>
            <div class="mc-section">
              <div class="mc-heading">
                <span class="mc-instruction">${strictMC ? "Select the correct answer:" : "Select an option / question to focus on:"}</span>
                ${selectedOption !== null && !solutionShown ? `<button type="button" class="btn quiet small" id="clearMcChoice">Clear choice</button>` : ""}
              </div>
              <div class="mc-options" role="radiogroup" aria-label="Multiple choice options">
                ${mc.options.map((opt, i) => {
                  const letter = String.fromCharCode(65 + i);
                  const isSel = selectedOption === i;
                  let optCls = "mc-option";
                  let statusBadge = "";
                  if (isSel) optCls += " is-selected";
                  if (solutionShown && correctIdx !== -1) {
                    if (i === correctIdx) {
                      optCls += " is-correct";
                      statusBadge = `<span class="mc-opt-status correct">✓ Correct</span>`;
                    } else if (isSel) {
                      optCls += " is-wrong";
                      statusBadge = `<span class="mc-opt-status wrong">✗ Your choice</span>`;
                    }
                  }
                  return `
                    <div class="${optCls}" data-idx="${i}" role="radio" aria-checked="${isSel}" tabindex="0">
                      <span class="mc-badge">${letter}</span>
                      <div class="mc-opt-content md">${renderMarkdown(cleanOptionText(opt), base)}</div>
                      ${statusBadge}
                    </div>
                  `;
                }).join("")}
              </div>
              ${solutionShown && correctIdx !== -1 ? `
                <div class="mc-eval-banner ${selectedOption === correctIdx ? "eval-success" : selectedOption !== null ? "eval-error" : "eval-info"}">
                  ${selectedOption === correctIdx
                    ? `🎉 <b>Correct!</b> Option ${String.fromCharCode(65 + correctIdx)} is the right answer.`
                    : selectedOption !== null
                      ? `❌ <b>Not quite.</b> You chose option ${String.fromCharCode(65 + selectedOption)}, but option ${String.fromCharCode(65 + correctIdx)} is correct.`
                      : `ℹ️ <b>Answer:</b> Option ${String.fromCharCode(65 + correctIdx)} is the correct answer.`}
                </div>
              ` : ""}
            </div>
            ${reasoningHtml}
          </div>
        `;
        taskArea.querySelectorAll(".mc-option").forEach((el) => {
          el.addEventListener("click", () => {
            const idx = parseInt(el.dataset.idx, 10);
            selectedOption = (selectedOption === idx) ? null : idx;
            savePref(mcKey, selectedOption);
            draw();
          });
          el.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              el.click();
            }
          });
        });
        document.getElementById("clearMcChoice")?.addEventListener("click", () => {
          selectedOption = null;
          savePref(mcKey, null);
          draw();
        });
      } else {
        taskArea.innerHTML = `<div class="task-card"><div class="task md">${renderMarkdown(ex.task, base)}</div>${reasoningHtml}</div>`;
      }

      const rInput = document.getElementById("reasoningInput");
      const rVoiceBtn = document.getElementById("reasoningVoiceBtn");
      const critiqueBtn = document.getElementById("critiqueBtn");

      if (rInput) {
        rInput.addEventListener("input", () => {
          draftReasoning = rInput.value;
          savePref(reasoningDraftKey, draftReasoning);
        });
      }

      if (rVoiceBtn && rInput) {
        wireVoiceToText(rVoiceBtn, rInput, () => {
          draftReasoning = rInput.value;
          savePref(reasoningDraftKey, draftReasoning);
        });
      }

      critiqueBtn?.addEventListener("click", () => {
        const explanation = (rInput ? rInput.value : "").trim();
        if (!explanation) {
          rInput?.focus();
          rInput?.classList.add("highlight-prompt");
          setTimeout(() => rInput?.classList.remove("highlight-prompt"), 1200);
          return;
        }

        let optText = "";
        if (mc && selectedOption !== null && mc.options[selectedOption]) {
          optText = `Option (${String.fromCharCode(65 + selectedOption)}): "${cleanOptionText(mc.options[selectedOption])}"`;
        }

        activeTaskContext = {
          task_id: ex.num,
          task_title: ex.title,
          task_text: ex.task,
          task_solution: after.length ? after.map((s) => `### ${s.title}\n${s.md}`).join("\n\n") : "",
          topic_id: topic.id,
          topic_title: topic.title,
          selected_option: optText,
          user_reasoning: explanation
        };

        openAssistant("assistant");

        const query = `Please critique my thought process on this exercise:

${optText ? `**My Decision / Choice:** ${optText}\n\n` : ""}**My Reasoning / Thought Process:**
> "${explanation}"

Please evaluate my reasoning:
1. **Accuracy of Decision:** Is my answer or direction right, partially right, or wrong?
2. **What was Spot-On:** What parts of my intuition and logic are accurate?
3. **Misconceptions or Traps:** Are there any flawed assumptions, logical leaps, or subtle traps in my reasoning?
4. **Expert Intuition:** How should an expert think about this problem intuitively?`;

        sendAssistantMessage(query);
      });
    }

    let html = hints.slice(0, shown).map((s, i) => block(s, i >= freshFrom)).join("");
    if (pausing) html += `<div class="pause reveal-in" tabindex="-1" id="pause"><h2>Before you look at the solution</h2>
      <p>You have been on this exercise for about ${minutes} minute${minutes === 1 ? "" : "s"}. Seeing the solution now teaches far less than one more honest try.</p>
      <ol><li>Read the task again and write down what is given and what is asked.</li>
        <li>Find the step where you get stuck, and say it in one sentence.</li>
        <li>Open one of these, then try that step again:</li></ol>
      ${related.length ? relatedList(related.slice(0, 4)) : '<p class="muted">This exercise has no related material yet.</p>'}
      <div class="row"><button class="btn primary" id="tryAgain">Try once more</button><button class="btn" id="showSol">Show solution</button></div></div>`;
    if (solutionShown) html += after.map((s) => block(s, true)).join("");
    document.getElementById("revealed").innerHTML = html;
    wireAnchors(document.getElementById("revealed"));

    let primary = "";
    if (solutionShown) {
      const curRev = PROGRESS.reviews[key];
      const curRating = curRev ? (curRev.rating || curRev.level) : null;
      const ratingHtml = `
        <div class="sr-rating-container" id="srRatingContainer">
          <div class="sr-rating-prompt">
            <span>🧠 How well did you understand this solution? Rate for spaced repetition:</span>
            ${curRev ? `<span class="muted small">(Interval: ${curRev.interval_days || 1}d, ${formatDueRelative(curRev.due_date)})</span>` : ""}
          </div>
          <div class="sr-btn-group">
            <button type="button" class="sr-btn sr-hard ${curRating === 'hard' ? 'is-selected' : ''}" id="rateHard" title="Need review soon (Press 1)">
              🔴 Hard <span class="muted small">(1d)</span>
            </button>
            <button type="button" class="sr-btn sr-med ${curRating === 'med' ? 'is-selected' : ''}" id="rateMed" title="Understood with effort (Press 2)">
              🟡 Medium <span class="muted small">(3d)</span>
            </button>
            <button type="button" class="sr-btn sr-easy ${curRating === 'easy' ? 'is-selected' : ''}" id="rateEasy" title="Solved effortlessly (Press 3)">
              🟢 Easy <span class="muted small">(7d)</span>
            </button>
          </div>
        </div>
      `;

      primary = `
        ${ratingHtml}
        <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
          ${!isSolved ? `<button class="btn primary" id="solveBtn">Mark as solved (m)</button>` : ""}
          ${nxt ? `<a class="btn primary" href="${go(nxt)}">Next exercise (j)</a>`
            : nextTopic ? `<a class="btn primary" href="#/practice/${enc(nextTopic.id)}">Go to topic ${esc(nextTopic.id)}</a>` : `<a class="btn primary" href="#/">Back to the study plan</a>`}
          ${isSolved ? `<button class="btn quiet" id="unsolveBtn">Mark as not solved</button>` : ""}
        </div>
      `;
    } else if (!pausing) {
      if (shown < hints.length) primary = `<button class="btn primary" id="hintBtn">Show ${esc(hints[shown].title.toLowerCase())} (h)</button>`;
      else if (after.length) primary = `<button class="btn primary" id="stuckBtn">I'm still stuck</button>`;
      if (after.length) primary += `<button class="btn quiet" id="answerBtn" title="Shows the solution so you can compare it with your answer">Check my answer (s)</button>`;
    }
    document.getElementById("actions").innerHTML = `${primary}<button type="button" class="btn assistant-ask-btn" id="askAssistantBtn" title="Ask local AI Tutor about this task (Ctrl+J)">✦ Ask AI Tutor</button><span class="pager">
      ${prev ? `<a class="btn" href="${go(prev)}" aria-label="Previous exercise, ${esc(prev.num)}">Previous (k)</a>` : ""}
      ${nxt ? `<a class="btn" href="${go(nxt)}" aria-label="Next exercise, ${esc(nxt.num)}">Next (j)</a>` : ""}</span>`;

    const metaEl = document.getElementById("exMeta");
    if (metaEl) metaEl.innerHTML = getMetaHtml();

    const focusLast = (sel) => {
      const el = [...document.querySelectorAll(sel)].pop();
      if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }
    };
    const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
    on("askAssistantBtn", () => openAssistant("assistant"));
    on("hintBtn", () => {
      shown += 1;
      history.replaceState(null, "", `#/practice/${enc(topic.id)}/${enc(ex.num)}?r=${shown}`);
      draw(shown - 1); focusLast("#revealed .reveal.hint");
    });
    on("stuckBtn", () => { pausing = true; draw(); focusLast("#pause"); });
    on("tryAgain", () => { pausing = false; draw(); document.getElementById("exTitle").scrollIntoView({ block: "start" }); });
    const reveal = () => { pausing = false; solutionShown = true; draw(); focusLast("#revealed .reveal.solution"); };
    on("showSol", reveal);
    on("answerBtn", reveal);
    on("rateHard", async () => { await saveReviewRating(key, "hard"); draw(); updateRail(); });
    on("rateMed", async () => { await saveReviewRating(key, "med"); draw(); updateRail(); });
    on("rateEasy", async () => { await saveReviewRating(key, "easy"); draw(); updateRail(); });
    on("solveBtn", async () => { await markSolved(key); draw(); updateRail(); });
    on("unsolveBtn", async () => { await markUnsolved(key); draw(); updateRail(); });
  }
  function updateRail() {  // solved marks and due indicators without a full re-render
    const s = loadSolved();
    const isDue = isExerciseDue(key);
    const a = document.querySelector(".rail a.on .tick");
    if (a) {
      const doneTick = s.has(key) ? '<span aria-hidden="true">✓</span><span class="sr">Solved:</span>' : "";
      const dueTick = isDue ? '<span class="due-tick" title="Due for spaced repetition review today">⏰</span>' : "";
      a.innerHTML = `${doneTick}${dueTick}`;
    }
    const metaEl = document.getElementById("exMeta");
    if (metaEl) metaEl.innerHTML = getMetaHtml();
  }
  draw();
  wireRail(topic);
  if (MOD.notes && data.path) {
    wireNotesToggle();
    notesPanel(data.path, `Topic ${topic.id}: ${topic.title}`);
  }
  if (!q.r) window.scrollTo(0, 0);
}

function wireRail(topic) {
  document.getElementById("topicSel")?.addEventListener("change", (e) => (location.hash = `#/practice/${enc(e.target.value)}`));
  document.getElementById("exSel")?.addEventListener("change", (e) => (location.hash = `#/practice/${enc(topic.id)}/${enc(e.target.value)}`));
  document.querySelectorAll(".rail details").forEach((d) => d.addEventListener("toggle", () => {
    const open = loadPref(railKey(), {}); open[d.dataset.topic] = d.open; savePref(railKey(), open);
  }));
  const btn = document.getElementById("railToggle");
  btn?.addEventListener("click", () => {
    const wrap = document.querySelector(".practice");
    const hidden = !wrap.classList.contains("rail-hidden");
    wrap.classList.toggle("rail-hidden", hidden);
    savePref(railKey() + ":hidden", hidden);
    btn.setAttribute("aria-expanded", String(!hidden));
    const label = hidden ? "Show the exercise list" : "Hide the exercise list";
    btn.title = label; btn.setAttribute("aria-label", label); btn.textContent = hidden ? "»" : "«";
  });
  const cur = document.querySelector(".rail a.on"), railEl = document.querySelector(".rail-scroll") || document.querySelector(".rail");
  if (cur && railEl) railEl.scrollTop = cur.offsetTop - railEl.clientHeight / 2;
}

/* ---------- Notes next to a file, saved as Markdown in the module's notes folder (an Obsidian vault) ---------- */
const notesHiddenKey = () => `taskdashboard:${MOD.id}:notesHidden`;
const notesHidden = () => loadPref(notesHiddenKey(), false);
const notesToggle = () => `<button class="btn quiet" id="notesToggle" aria-controls="notesPanel" aria-expanded="${!notesHidden()}">${notesHidden() ? "Show notes" : "Hide notes"}</button>`;

/* ---------- Voice-to-Text Dictation (Web Speech API) ---------- */
function wireVoiceToText(btn, textarea, onUpdate) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    if (btn) {
      btn.title = "Voice recognition requires Chrome, Edge, or a Chromium browser";
      btn.onclick = () => alert("Voice dictation is supported in Google Chrome, Microsoft Edge, and Chromium-based browsers.");
    }
    return null;
  }

  let recognition = null;
  let isListening = false;

  function stop() {
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
    isListening = false;
    btn?.classList.remove("is-listening");
    const lbl = btn?.querySelector(".voice-label");
    if (lbl) lbl.textContent = "Dictate";
    const icn = btn?.querySelector(".voice-icon");
    if (icn) icn.textContent = "🎙️";
  }

  function start() {
    try {
      recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || "en-US";

      let finalTranscript = "";

      recognition.onstart = () => {
        isListening = true;
        btn?.classList.add("is-listening");
        const lbl = btn?.querySelector(".voice-label");
        if (lbl) lbl.textContent = "Listening…";
        const icn = btn?.querySelector(".voice-icon");
        if (icn) icn.textContent = "🔴";
      };

      recognition.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; ++i) {
          if (e.results[i].isFinal) {
            finalTranscript += e.results[i][0].transcript + " ";
          } else {
            interim += e.results[i][0].transcript;
          }
        }
        if (finalTranscript || interim) {
          const textToInsert = (finalTranscript + (interim ? " " + interim : "")).trim();
          if (textToInsert && textarea) {
            const startPos = textarea.selectionStart ?? textarea.value.length;
            const endPos = textarea.selectionEnd ?? textarea.value.length;
            const val = textarea.value;
            const prefix = (startPos > 0 && val[startPos - 1] !== " " && val[startPos - 1] !== "\n") ? " " : "";
            textarea.value = val.slice(0, startPos) + prefix + textToInsert + val.slice(endPos);
            textarea.selectionStart = textarea.selectionEnd = startPos + prefix.length + textToInsert.length;
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            finalTranscript = "";
            if (onUpdate) onUpdate();
          }
        }
      };

      recognition.onerror = (err) => {
        console.warn("Speech recognition error:", err);
        stop();
      };

      recognition.onend = () => {
        stop();
      };

      recognition.start();
    } catch (e) {
      console.warn("Failed to start speech recognition:", e);
      stop();
    }
  }

  btn?.addEventListener("click", (e) => {
    e.preventDefault();
    if (isListening) stop();
    else start();
  });

  return { stop, start };
}

/* ---------- AI Tutor & Side Panel Tabs ---------- */
const panelTabKey = () => `taskdashboard:${MOD.id}:panelTab`;
const getActivePanelTab = () => loadPref(panelTabKey(), "notes");

const notesAside = () => `<aside class="notes" id="notesPanel" aria-labelledby="notesTitle">
  <div class="resizer resizer-left" data-resize="notes" title="Drag to resize panel (double-click to reset)"></div>
  <div class="panel-tab-bar" role="tablist">
    <button class="panel-tab ${getActivePanelTab() === "notes" ? "on" : ""}" id="tabNotes" role="tab" type="button">📝 Notes</button>
    <button class="panel-tab ${getActivePanelTab() === "assistant" ? "on" : ""}" id="tabAssistant" role="tab" type="button">✦ AI Tutor <span class="panel-tab-badge" id="tabAssistantBadge" title="Ollama ready"></span></button>
  </div>
  <div class="notes-body" id="notesBody" style="${getActivePanelTab() === "notes" ? "" : "display:none"}"><div class="loading" style="padding:8px">Loading notes…</div></div>
  <div class="assistant-body" id="assistantBody" style="${getActivePanelTab() === "assistant" ? "" : "display:none"}"></div>
</aside>`;

function wirePanelTabs() {
  const btnNotes = document.getElementById("tabNotes");
  const btnAssist = document.getElementById("tabAssistant");
  const notesBody = document.getElementById("notesBody");
  const assistBody = document.getElementById("assistantBody");

  function switchTab(tab) {
    savePref(panelTabKey(), tab);
    btnNotes?.classList.toggle("on", tab === "notes");
    btnAssist?.classList.toggle("on", tab === "assistant");
    if (notesBody) notesBody.style.display = tab === "notes" ? "" : "none";
    if (assistBody) {
      assistBody.style.display = tab === "assistant" ? "" : "none";
      if (tab === "assistant") renderAssistant(assistBody);
    }
  }

  btnNotes?.addEventListener("click", () => switchTab("notes"));
  btnAssist?.addEventListener("click", () => switchTab("assistant"));
  if (getActivePanelTab() === "assistant" && assistBody) {
    renderAssistant(assistBody);
  }
}

function wireNotesToggle() {
  const b = document.getElementById("notesToggle");
  b?.addEventListener("click", () => {
    const v = document.getElementById("viewer") || document.querySelector(".practice");
    if (!v) return;
    const hidden = !v.classList.contains("notes-hidden");
    v.classList.toggle("notes-hidden", hidden); savePref(notesHiddenKey(), hidden);
    b.textContent = hidden ? "Show notes" : "Hide notes"; b.setAttribute("aria-expanded", String(!hidden));
    if (!hidden) {
      if (getActivePanelTab() === "assistant") {
        document.getElementById("assistantInput")?.focus();
      } else {
        document.getElementById("noteText")?.focus();
      }
    }
  });
  wirePanelTabs();
}

/* ---------- AI Assistant Engine (Local Ollama / Qwen 2.5) ---------- */
let activeTaskContext = null;
let assistantMessages = [];
let isStreaming = false;
let currentAbortController = null;
let assistantStatus = { available: false, models: [], active_model: "qwen2.5:7b" };

function loadAssistantHistory() {
  try {
    const raw = localStorage.getItem(`taskdashboard:assistant:history:${MOD ? MOD.id : "ml1"}`);
    if (raw) assistantMessages = JSON.parse(raw);
  } catch (e) {
    assistantMessages = [];
  }
}

function saveAssistantHistory() {
  try {
    localStorage.setItem(`taskdashboard:assistant:history:${MOD ? MOD.id : "ml1"}`, JSON.stringify(assistantMessages.slice(-30)));
  } catch (e) {}
}

async function checkAssistantStatus() {
  try {
    const res = await api("assistant_status");
    if (res && res.available) {
      assistantStatus = res;
    } else {
      assistantStatus.available = false;
    }
  } catch (e) {
    assistantStatus.available = false;
  }
  updateAssistantStatusUI();
}

function updateAssistantStatusUI() {
  const dots = document.querySelectorAll(".status-dot");
  const labels = document.querySelectorAll(".status-label");
  const badge = document.getElementById("tabAssistantBadge");
  dots.forEach(d => {
    d.className = "status-dot " + (assistantStatus.available ? "online" : "offline");
  });
  labels.forEach(l => {
    l.textContent = assistantStatus.available ? `Local (qwen2.5:7b)` : `Offline`;
  });
  if (badge) {
    badge.style.background = assistantStatus.available ? "var(--green)" : "var(--red)";
  }
}

function openAssistant(tab = "assistant") {
  const panel = document.getElementById("notesPanel");
  const container = document.getElementById("viewer") || document.querySelector(".practice");
  if (panel && container) {
    container.classList.remove("notes-hidden");
    savePref(notesHiddenKey(), false);
    const toggleBtn = document.getElementById("notesToggle");
    if (toggleBtn) {
      toggleBtn.textContent = "Hide notes";
      toggleBtn.setAttribute("aria-expanded", "true");
    }
    const tabBtn = document.getElementById("tabAssistant");
    if (tabBtn) tabBtn.click();
    else {
      const assistBody = document.getElementById("assistantBody");
      if (assistBody) renderAssistant(assistBody);
    }
    setTimeout(() => document.getElementById("assistantInput")?.focus(), 80);
  } else {
    const drawer = document.getElementById("assistantDrawer");
    const mount = document.getElementById("drawerMount");
    if (drawer && mount) {
      drawer.classList.add("is-open");
      drawer.setAttribute("aria-hidden", "false");
      document.getElementById("assistantToggle")?.classList.add("is-open");
      renderAssistant(mount);
      setTimeout(() => document.getElementById("assistantInput")?.focus(), 80);
    }
  }
}

function closeAssistantDrawer() {
  const drawer = document.getElementById("assistantDrawer");
  if (drawer) {
    drawer.classList.remove("is-open");
    drawer.setAttribute("aria-hidden", "true");
    document.getElementById("assistantToggle")?.classList.remove("is-open");
  }
}

function getAssistantChipsHtml() {
  if (activeTaskContext) {
    return `
      <button type="button" class="prompt-chip" data-prompt="Drill me step-by-step on this exercise: ask me for the first mathematical step, then wait for my reply.">🎓 Step-by-step Socratic drill</button>
      <button type="button" class="prompt-chip" data-prompt="Explain the intuition behind this task in simple, plain English without heavy math.">💡 Intuition in plain English</button>
      <button type="button" class="prompt-chip" data-prompt="Explain each mathematical formula and symbol in this task step-by-step.">📐 Explain formulas & symbols</button>
      <button type="button" class="prompt-chip" data-prompt="What is the most common exam trap or mistake students make on this type of problem?">⚠️ Common exam trap</button>
      <button type="button" class="prompt-chip" data-prompt="Give me a gentle hint for this exercise without giving away the full answer.">🧩 Gentle hint (no spoilers)</button>
    `;
  }
  return `
    <button type="button" class="prompt-chip" data-prompt="What is the Bayes error in simple terms, and why is it called irreducible?">💡 What is Bayes error?</button>
    <button type="button" class="prompt-chip" data-prompt="Explain convex and concave functions simply with visual intuition.">📐 Convex vs Concave</button>
    <button type="button" class="prompt-chip" data-prompt="What are Lagrange multipliers and KKT conditions in plain English?">⚖️ Lagrange & KKT intuition</button>
    <button type="button" class="prompt-chip" data-prompt="What is Mercer's theorem, and why is the Gram matrix required to be positive semi-definite?">🧪 Mercer's theorem intuition</button>
    <button type="button" class="prompt-chip" data-prompt="What is a loss function in machine learning, and why do we need it?">🎯 What is a loss function?</button>
  `;
}

function renderGroundingChips(assistantEl, grounding) {
  if (!grounding || !grounding.length) return;
  let gBox = assistantEl.querySelector(".chat-grounding");
  if (!gBox) {
    gBox = document.createElement("div");
    gBox.className = "chat-grounding";
    const mdEl = assistantEl.querySelector(".md");
    if (mdEl) assistantEl.insertBefore(gBox, mdEl);
    else assistantEl.appendChild(gBox);
  }
  gBox.innerHTML = `<span class="grounding-label" title="Referenced course slide pages">📚 Course references:</span> ` +
    grounding.map(g => `<a class="grounding-chip" href="#/materials/${esc(g.path)}${g.page ? "?page=" + esc(g.page) : ""}" target="_blank" rel="noopener" title="${esc(g.snippet || '')}"><b>${esc(g.file)}</b> (p. ${esc(g.page)})</a>`).join(" ");
}

let currentSpeakingBtn = null;

function speakAssistantMsg(content, btn) {
  if (!("speechSynthesis" in window)) {
    alert("Speech synthesis is not supported in this browser.");
    return;
  }
  if (window.speechSynthesis.speaking) {
    window.speechSynthesis.cancel();
    if (currentSpeakingBtn) {
      currentSpeakingBtn.innerHTML = "🔊 Listen";
      if (currentSpeakingBtn === btn) {
        currentSpeakingBtn = null;
        return;
      }
    }
  }

  let text = (content || "")
    .replace(/\$\$(.*?)\$\$/gs, " mathematical formula ")
    .replace(/\$(.*?)\$/g, " $1 ")
    .replace(/```[\s\S]*?```/g, " code block omitted ")
    .replace(/[*#_`~>]/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .trim();

  if (!text) return;

  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 1.05;
  utter.pitch = 1.0;

  btn.innerHTML = "⏹ Stop";
  currentSpeakingBtn = btn;

  utter.onend = () => {
    btn.innerHTML = "🔊 Listen";
    if (currentSpeakingBtn === btn) currentSpeakingBtn = null;
  };
  utter.onerror = () => {
    btn.innerHTML = "🔊 Listen";
    if (currentSpeakingBtn === btn) currentSpeakingBtn = null;
  };

  window.speechSynthesis.speak(utter);
}

async function clipAssistantMsgToNotes(content, btn) {
  if (!content) return;
  const originalText = btn.innerHTML;
  btn.innerHTML = "⏳ Clipping…";
  btn.disabled = true;

  const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const clipBlock = `\n\n---\n### ✦ AI Tutor (${timestamp})\n${content}\n`;

  const noteTa = document.getElementById("noteInput");
  if (noteTa) {
    noteTa.value = (noteTa.value || "").trimEnd() + clipBlock;
    noteTa.dispatchEvent(new Event("input", { bubbles: true }));
    btn.innerHTML = "✓ Clipped to note!";
    setTimeout(() => { btn.innerHTML = originalText; btn.disabled = false; }, 2000);
    return;
  }

  const sourcePath = activeTaskContext?.path || (location.hash.includes("/practice/") ? "practice_notes.md" : "study_notes.md");
  try {
    const existing = await api("note", { path: sourcePath }).catch(() => ({ body: "", frontmatter: {} }));
    const newBody = (existing.body || "").trimEnd() + clipBlock;
    await api("note", { path: sourcePath, body: newBody, frontmatter: existing.frontmatter || {} });
    btn.innerHTML = "✓ Clipped to note!";
  } catch (err) {
    btn.innerHTML = "⚠️ Failed to save";
  }
  setTimeout(() => { btn.innerHTML = originalText; btn.disabled = false; }, 2000);
}

function renderAssistantMsgActions(assistantEl, msg) {
  if (!assistantEl || !msg || !msg.content) return;
  let act = assistantEl.querySelector(".chat-msg-actions");
  if (!act) {
    act = document.createElement("div");
    act.className = "chat-msg-actions";
    assistantEl.appendChild(act);
  }
  act.innerHTML = `
    <button type="button" class="chat-act-btn clip-note-btn" title="Append this explanation to active Obsidian note">📥 Clip to notes</button>
    <button type="button" class="chat-act-btn speak-btn" title="Read aloud (Text to Speech)">🔊 Listen</button>
    <button type="button" class="chat-act-btn copy-btn" title="Copy message text">📋 Copy</button>
  `;
  act.querySelector(".clip-note-btn").onclick = (e) => clipAssistantMsgToNotes(msg.content, e.currentTarget);
  act.querySelector(".speak-btn").onclick = (e) => speakAssistantMsg(msg.content, e.currentTarget);
  act.querySelector(".copy-btn").onclick = async (e) => {
    await navigator.clipboard.writeText(msg.content);
    const b = e.currentTarget;
    const old = b.textContent;
    b.textContent = "✓ Copied!";
    setTimeout(() => (b.textContent = old), 1500);
  };
}

function renderMessagesList(msgList) {
  if (!msgList) return;
  if (!assistantMessages.length) {
    msgList.innerHTML = `
      <div class="chat-msg assistant">
        <div class="msg-author">AI Tutor (qwen2.5:7b)</div>
        <div class="md">
          <p>👋 Hello! I am your <b>local Machine Learning tutor</b> running directly on your AMD GPU with Qwen 2.5.</p>
          <p>I'm here to explain concepts with <b>plain-English intuition</b>, break down math formulas step-by-step, and clarify why choices are right or wrong.</p>
          <p class="muted small">Pick a prompt chip below or ask any question!</p>
        </div>
      </div>
    `;
    return;
  }

  let html = "";
  for (const m of assistantMessages) {
    if (m.role === "user") {
      html += `
        <div class="chat-msg user">
          <div class="msg-author">You</div>
          <div class="md"><p>${esc(m.content)}</p></div>
        </div>
      `;
    } else {
      const gHtml = m.grounding && m.grounding.length ? `
        <div class="chat-grounding">
          <span class="grounding-label" title="Referenced course slide pages">📚 Course references:</span>
          ${m.grounding.map(g => `<a class="grounding-chip" href="#/materials/${esc(g.path)}${g.page ? "?page=" + esc(g.page) : ""}" target="_blank" rel="noopener" title="${esc(g.snippet || '')}"><b>${esc(g.file)}</b> (p. ${esc(g.page)})</a>`).join(" ")}
        </div>
      ` : "";
      const actionsHtml = m.content ? `
        <div class="chat-msg-actions">
          <button type="button" class="chat-act-btn clip-note-btn" title="Append this explanation to active Obsidian note">📥 Clip to notes</button>
          <button type="button" class="chat-act-btn speak-btn" title="Read aloud (Text to Speech)">🔊 Listen</button>
          <button type="button" class="chat-act-btn copy-btn" title="Copy text">📋 Copy</button>
        </div>
      ` : "";
      html += `
        <div class="chat-msg assistant" data-msg-idx="${assistantMessages.indexOf(m)}">
          <div class="msg-author">AI Tutor (qwen2.5:7b)</div>
          ${gHtml}
          <div class="md">${renderMarkdown(m.content, "")}</div>
          ${actionsHtml}
        </div>
      `;
    }
  }
  msgList.innerHTML = html;
  msgList.scrollTop = msgList.scrollHeight;

  msgList.querySelectorAll(".chat-msg.assistant").forEach(el => {
    const idx = parseInt(el.dataset.msgIdx, 10);
    const msg = assistantMessages[idx];
    if (msg) {
      el.querySelector(".clip-note-btn")?.addEventListener("click", (e) => clipAssistantMsgToNotes(msg.content, e.currentTarget));
      el.querySelector(".speak-btn")?.addEventListener("click", (e) => speakAssistantMsg(msg.content, e.currentTarget));
      el.querySelector(".copy-btn")?.addEventListener("click", async (e) => {
        await navigator.clipboard.writeText(msg.content);
        const b = e.currentTarget;
        const old = b.textContent;
        b.textContent = "✓ Copied!";
        setTimeout(() => (b.textContent = old), 1500);
      });
    }
  });
}

const TUTOR_FONT_SIZES = [85, 92, 100, 110, 120, 130, 145];

function getSavedTutorFontSize() {
  const s = parseInt(localStorage.getItem("taskdashboard:tutor_font_size"), 10);
  return isNaN(s) ? 100 : s;
}

function applyTutorFontSize(size) {
  const clamped = Math.min(145, Math.max(85, Math.round(size)));
  const scale = clamped / 100;
  if (clamped === 100) {
    document.documentElement.style.removeProperty("--tutor-font-scale");
    localStorage.removeItem("taskdashboard:tutor_font_size");
  } else {
    document.documentElement.style.setProperty("--tutor-font-scale", String(scale));
    localStorage.setItem("taskdashboard:tutor_font_size", clamped);
  }
  document.querySelectorAll(".assistant-font-val").forEach(el => el.textContent = `${clamped}%`);
  document.querySelectorAll(".assistant-font-btn[data-dir='dec']").forEach(el => el.disabled = clamped <= TUTOR_FONT_SIZES[0]);
  document.querySelectorAll(".assistant-font-btn[data-dir='inc']").forEach(el => el.disabled = clamped >= TUTOR_FONT_SIZES[TUTOR_FONT_SIZES.length - 1]);
}

function stepTutorFontSize(delta) {
  const cur = getSavedTutorFontSize();
  let idx = TUTOR_FONT_SIZES.indexOf(cur);
  if (idx === -1) {
    idx = TUTOR_FONT_SIZES.reduce((best, s, i) => Math.abs(s - cur) < Math.abs(TUTOR_FONT_SIZES[best] - cur) ? i : best, 2);
  }
  const nextIdx = Math.max(0, Math.min(TUTOR_FONT_SIZES.length - 1, idx + delta));
  applyTutorFontSize(TUTOR_FONT_SIZES[nextIdx]);
}

function renderAssistant(container) {
  if (!container) return;
  loadAssistantHistory();

  const isDrawer = container.id === "drawerMount" || container.closest("#assistantDrawer");
  const curSize = getSavedTutorFontSize();

  const ctxHtml = activeTaskContext ? `
    <div class="context-banner" id="assistantCtxBanner">
      <span class="ctx-title" title="${esc(activeTaskContext.task_title)}">📌 Context: <b>Task ${esc(activeTaskContext.task_id)}</b> ${esc(activeTaskContext.task_title)}</span>
      <button type="button" class="context-remove-btn" id="removeContextBtn" title="Detach task context (ask general questions)">✕</button>
    </div>` : "";

  container.innerHTML = `
    <div class="assistant-header">
      <div class="assistant-title-row">
        <h2>✦ AI Course Tutor</h2>
        <div class="assistant-header-actions">
          <div class="assistant-font-ctrl" role="group" aria-label="AI Tutor Font Size" title="Adjust AI Tutor font size">
            <button type="button" class="assistant-font-btn" data-dir="dec" title="Decrease font size (A−)" aria-label="Decrease font size">A−</button>
            <button type="button" class="assistant-font-val" title="Click to reset font size (100%)" aria-label="Reset font size">${curSize}%</button>
            <button type="button" class="assistant-font-btn" data-dir="inc" title="Increase font size (A+)" aria-label="Increase font size">A+</button>
          </div>
          <button type="button" class="btn quiet small assistant-clear-btn" id="clearChatBtn" title="Clear conversation history">🗑️</button>
          ${isDrawer ? `<button type="button" class="btn quiet small assistant-close-btn" id="drawerCloseBtn" title="Close AI Tutor (Esc)" aria-label="Close AI Tutor">✕</button>` : ""}
        </div>
      </div>
      <div class="assistant-meta">
        <span class="assistant-meta-left">
          <span class="status-dot ${assistantStatus.available ? "online" : "offline"}"></span>
          <span class="status-label">${assistantStatus.available ? "Local (qwen2.5:7b)" : "Offline"}</span>
        </span>
      </div>
    </div>
    ${ctxHtml}
    <div class="assistant-messages" id="assistantMessages"></div>
    <div class="assistant-chips" id="assistantChips">
      ${getAssistantChipsHtml()}
    </div>
    <div class="assistant-input-wrap">
      <div class="assistant-input-row">
        <textarea class="assistant-textarea" id="assistantInput" placeholder="Ask a question about this task, formulas, intuition..." rows="1" spellcheck="true"></textarea>
        <button type="button" class="assistant-send-btn" id="assistantSend" title="Send message (Enter)">➤</button>
      </div>
      <div class="assistant-hint-row">
        <span>Runs 100% locally on your RX 6600 XT</span>
        <span>Shift+Enter newline</span>
      </div>
    </div>
  `;

  applyTutorFontSize(curSize);

  container.querySelectorAll(".assistant-font-btn[data-dir='dec']").forEach(btn => {
    btn.addEventListener("click", () => stepTutorFontSize(-1));
  });
  container.querySelectorAll(".assistant-font-btn[data-dir='inc']").forEach(btn => {
    btn.addEventListener("click", () => stepTutorFontSize(1));
  });
  container.querySelectorAll(".assistant-font-val").forEach(btn => {
    btn.addEventListener("click", () => applyTutorFontSize(100));
  });
  container.querySelector("#drawerCloseBtn")?.addEventListener("click", () => closeAssistantDrawer());

  const msgList = container.querySelector("#assistantMessages");
  renderMessagesList(msgList);

  container.querySelector("#removeContextBtn")?.addEventListener("click", () => {
    activeTaskContext = null;
    renderAssistant(container);
  });

  container.querySelector("#clearChatBtn")?.addEventListener("click", () => {
    assistantMessages = [];
    saveAssistantHistory();
    renderAssistant(container);
  });

  const ta = container.querySelector("#assistantInput");
  const sendBtn = container.querySelector("#assistantSend");

  ta?.addEventListener("input", () => {
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
  });

  ta?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitAssistantQuery();
    }
  });

  sendBtn?.addEventListener("click", () => {
    if (isStreaming) {
      currentAbortController?.abort();
    } else {
      submitAssistantQuery();
    }
  });

  container.querySelectorAll(".prompt-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const prompt = chip.dataset.prompt;
      if (prompt) {
        if (ta) ta.value = prompt;
        submitAssistantQuery();
      }
    });
  });

  function submitAssistantQuery() {
    if (!ta) return;
    const text = ta.value.trim();
    if (!text || isStreaming) return;
    ta.value = "";
    ta.style.height = "auto";
    sendAssistantMessage(text, container);
  }

  checkAssistantStatus();
}

async function sendAssistantMessage(text, container) {
  if (isStreaming) return;
  const msgList = container?.querySelector("#assistantMessages") || document.querySelector("#assistantMessages");
  const sendBtn = container?.querySelector("#assistantSend") || document.querySelector("#assistantSend");

  assistantMessages.push({ role: "user", content: text });
  renderMessagesList(msgList);

  const assistantMsg = { role: "assistant", content: "" };
  assistantMessages.push(assistantMsg);

  const assistantEl = document.createElement("div");
  assistantEl.className = "chat-msg assistant";
  assistantEl.innerHTML = `
    <div class="msg-author">AI Tutor (qwen2.5:7b)</div>
    <div class="md"><span class="chat-cursor"></span></div>
  `;
  msgList.appendChild(assistantEl);
  msgList.scrollTop = msgList.scrollHeight;
  const mdContainer = assistantEl.querySelector(".md");

  isStreaming = true;
  currentAbortController = new AbortController();
  if (sendBtn) {
    sendBtn.textContent = "⏹";
    sendBtn.title = "Stop generating";
    sendBtn.classList.add("stop");
  }

  try {
    const res = await fetch("api/assistant/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-TaskDashboard": "1"
      },
      body: JSON.stringify({
        messages: assistantMessages.slice(0, -1),
        context: activeTaskContext,
        model: assistantStatus.active_model || "qwen2.5:7b"
      }),
      signal: currentAbortController.signal
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      assistantMsg.content = `⚠️ **Error:** ${err.error || res.statusText || "Could not reach local model"}`;
      mdContainer.innerHTML = renderMarkdown(assistantMsg.content, "");
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop();

      for (const block of parts) {
        for (const line of block.split("\n")) {
          if (line.startsWith("data: ")) {
            const raw = line.slice(6).trim();
            if (raw === "[DONE]") break;
            try {
              const parsed = JSON.parse(raw);
              if (parsed.grounding && parsed.grounding.length) {
                assistantMsg.grounding = parsed.grounding;
                renderGroundingChips(assistantEl, parsed.grounding);
              }
              if (parsed.delta) {
                assistantMsg.content += parsed.delta;
                mdContainer.innerHTML = renderMarkdown(assistantMsg.content, "") + '<span class="chat-cursor"></span>';
                msgList.scrollTop = msgList.scrollHeight;
              }
            } catch (e) {}
          }
        }
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      assistantMsg.content += " *(stopped)*";
    } else {
      assistantMsg.content += `\n\n⚠️ **Request failed:** ${err.message}`;
    }
  } finally {
    isStreaming = false;
    currentAbortController = null;
    if (sendBtn) {
      sendBtn.textContent = "➤";
      sendBtn.title = "Send message (Enter)";
      sendBtn.classList.remove("stop");
    }
    mdContainer.innerHTML = renderMarkdown(assistantMsg.content, "");
    renderAssistantMsgActions(assistantEl, assistantMsg);
    msgList.scrollTop = msgList.scrollHeight;
    saveAssistantHistory();
  }
}

function initAssistant() {
  applyTutorFontSize(getSavedTutorFontSize());
  checkAssistantStatus();

  const toggleBtn = document.getElementById("assistantToggle");
  toggleBtn?.addEventListener("click", () => {
    const drawer = document.getElementById("assistantDrawer");
    const panel = document.getElementById("notesPanel");
    if (panel) {
      const container = document.getElementById("viewer") || document.querySelector(".practice");
      const isHidden = container?.classList.contains("notes-hidden");
      const isNotesTab = getActivePanelTab() === "notes";
      if (isHidden || isNotesTab) {
        openAssistant("assistant");
      } else {
        container?.classList.add("notes-hidden");
        savePref(notesHiddenKey(), true);
        const b = document.getElementById("notesToggle");
        if (b) { b.textContent = "Show notes"; b.setAttribute("aria-expanded", "false"); }
      }
    } else {
      if (drawer?.classList.contains("is-open")) {
        closeAssistantDrawer();
      } else {
        openAssistant();
      }
    }
  });

  document.getElementById("assistantDrawerBackdrop")?.addEventListener("click", closeAssistantDrawer);

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
      e.preventDefault();
      document.getElementById("assistantToggle")?.click();
    }
    if (e.key === "Escape") {
      closeAssistantDrawer();
    }
  });
}

async function notesPanel(path, title) {
  const el = document.getElementById("notesPanel");
  if (!el) return;
  const target = document.getElementById("notesBody") || el;
  let note;
  try { note = await api("note", { path }, { fresh: true }); } catch (e) { target.innerHTML = `<p class="status err">Notes could not be loaded: ${esc(e.message)}</p>`; return; }
  if (!note.enabled) { target.innerHTML = `<h2 id="notesTitle">Notes</h2><p class="muted small">Notes are off for this module. Add <code>"notes_dir"</code> to it in <code>config.json</code> and restart the server.</p>`; return; }
  let mtime = note.mtime, saved = note.text, timer = null, saving = false, preview = false;
  const fileName = note.file.split(/[\\/]/).pop();
  target.innerHTML = `<div class="row" style="gap:8px"><h2 id="notesTitle">Notes on ${esc(title)}</h2><span class="sp"></span>
      <button class="btn quiet voice-btn" id="noteVoiceBtn" title="Voice to text (Click to dictate)"><span class="voice-icon">🎙️</span> <span class="voice-label">Dictate</span></button>
      <button class="btn quiet" id="notePreview" aria-pressed="false">Preview</button></div>
    <p class="where">Saved in Obsidian (${note.vault ? `vault “${esc(note.vault)}”` : ""}) as <b>${esc(fileName)}</b>.${note.obsidian ? ` <a href="${esc(note.obsidian)}">Open in Obsidian</a>` : ""}</p>
    <div class="notes-toolbar" role="toolbar" aria-label="Notes formatting toolbar">
      <button type="button" class="notes-tool-btn" data-tool="bold" title="Bold (Ctrl+B)"><b>B</b></button>
      <button type="button" class="notes-tool-btn" data-tool="italic" title="Italic (Ctrl+I)"><i>I</i></button>
      <button type="button" class="notes-tool-btn" data-tool="math" title="Math formula ($...$)">$$</button>
      <button type="button" class="notes-tool-btn" data-tool="list" title="Bullet item">• List</button>
      <button type="button" class="notes-tool-btn" data-tool="task" title="Insert current task heading">📌 Task</button>
      <button type="button" class="notes-tool-btn" data-tool="time" title="Insert timestamp">⏱ Time</button>
      <span class="sp"></span>
      <button type="button" class="notes-tool-btn ai-tool" id="organizeNotesBtn" title="Use local AI to clean up / organize your notes">✦ Clean with AI</button>
    </div>
    <textarea id="noteText" aria-label="Notes on ${esc(title)}" placeholder="Write or speak what you want to remember: key intuition, formulas, questions for the tutorial…" spellcheck="true">${esc(note.text)}</textarea>
    <div class="preview md" id="notePrev" hidden></div>
    <div class="notes-footer-row">
      <p class="status" id="noteStatus" role="status" aria-live="polite">${note.exists ? `Saved ${ago(note.mtime)}` : "Nothing saved yet. Notes save as you type."}</p>
      <span class="notes-word-count" id="notesWordCount">0 words</span>
    </div>`;
  const ta = document.getElementById("noteText"), st = document.getElementById("noteStatus"), wc = document.getElementById("notesWordCount");
  const setStatus = (text, cls = "") => { st.textContent = text; st.className = "status " + cls; };

  function updateWordCount() {
    if (!wc || !ta) return;
    const txt = ta.value.trim();
    const words = txt ? (txt.match(/\S+/g) || []).length : 0;
    wc.textContent = `${words} word${words === 1 ? "" : "s"} · ${ta.value.length} chars`;
  }
  updateWordCount();

  // Wire Voice-to-Text
  wireVoiceToText(document.getElementById("noteVoiceBtn"), ta, updateWordCount);

  // Wire Formatting Toolbar
  target.querySelectorAll(".notes-tool-btn[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tool = btn.dataset.tool;
      const sStart = ta.selectionStart, sEnd = ta.selectionEnd, val = ta.value;
      const sel = val.slice(sStart, sEnd);
      let ins = "", newPos = sEnd;
      if (tool === "bold") {
        ins = `**${sel || "bold text"}**`;
        newPos = sStart + (sel ? ins.length : 2);
      } else if (tool === "italic") {
        ins = `*${sel || "italic text"}*`;
        newPos = sStart + (sel ? ins.length : 1);
      } else if (tool === "math") {
        ins = sel ? `$${sel}$` : `$$ \\lambda_1 \\le \\mathrm{Tr}(S) $$`;
        newPos = sStart + ins.length;
      } else if (tool === "list") {
        ins = (sStart > 0 && val[sStart - 1] !== "\n" ? "\n" : "") + `- ${sel || "point"}\n`;
        newPos = sStart + ins.length;
      } else if (tool === "task") {
        if (activeTaskContext) {
          ins = `\n\n### Exercise ${activeTaskContext.task_id}: ${activeTaskContext.task_title}\n`;
        } else {
          ins = `\n\n### Note: ${title}\n`;
        }
        newPos = sStart + ins.length;
      } else if (tool === "time") {
        ins = `[${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}] `;
        newPos = sStart + ins.length;
      }
      if (ins) {
        ta.value = val.slice(0, sStart) + ins + val.slice(sEnd);
        ta.selectionStart = ta.selectionEnd = newPos;
        ta.focus();
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        updateWordCount();
      }
    });
  });

  // Wire AI Clean / Organize Note
  document.getElementById("organizeNotesBtn")?.addEventListener("click", async () => {
    const raw = ta.value.trim();
    if (!raw) return;
    setStatus("Cleaning note with local AI…");
    try {
      const res = await fetch("api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
        body: JSON.stringify({
          messages: [{
            role: "user",
            content: `Please clean up, organize, and structure the following student study notes for ${title}. Format with clean bullet points, bold key terms, and format math with LaTeX $...$. Keep all original facts and details intact. Notes:\n\n${raw}`
          }],
          context: activeTaskContext,
          model: assistantStatus.active_model || "qwen2.5:7b"
        })
      });
      if (!res.ok) throw new Error("Could not reach model");
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "", cleaned = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop();
        for (const p of parts) {
          for (const l of p.split("\n")) {
            if (l.startsWith("data: ")) {
              const d = l.slice(6).trim();
              if (d === "[DONE]") break;
              try { const j = JSON.parse(d); if (j.delta) cleaned += j.delta; } catch (_) {}
            }
          }
        }
      }
      if (cleaned.trim()) {
        ta.value = cleaned.trim();
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        setStatus("Cleaned with AI!");
        updateWordCount();
      }
    } catch (e) {
      setStatus("Failed to clean with AI: " + e.message, "err");
    }
  });

  async function save() {
    clearTimeout(timer);
    if (saving || ta.value === saved) return;
    saving = true; setStatus("Saving…");
    const text = ta.value;
    try {
      const r = await fetch("api/note", { method: "POST", headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
        body: JSON.stringify({ path, text, base_mtime: mtime }) });
      const j = await r.json();
      if (r.status === 409) {
        setStatus("This note was changed in Obsidian. Copy your text, then reload the page to see the newer version.", "err");
      } else if (!r.ok) {
        setStatus(`Not saved: ${j.error || r.statusText}`, "err");
      } else {
        saved = text; mtime = j.mtime;
        setStatus(j.exists ? `Saved to Obsidian at ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Nothing to save.", j.exists ? "ok" : "");
      }
    } catch (e) {
      setStatus("Not saved: the server is not reachable. Your text is still here.", "err");
    } finally { saving = false; }
    if (ta.value !== saved && st.className.indexOf("err") < 0) schedule();
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(save, 900); };
  ta.addEventListener("input", () => { setStatus("Unsaved changes…"); schedule(); updateWordCount(); });
  ta.addEventListener("blur", save);
  ta.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); } });
  document.getElementById("notePreview").addEventListener("click", (e) => {
    preview = !preview;
    const pv = document.getElementById("notePrev");
    if (preview) { pv.innerHTML = renderMarkdown(ta.value || "_Nothing written yet._", ""); }
    pv.hidden = !preview; ta.hidden = preview;
    e.currentTarget.textContent = preview ? "Edit" : "Preview"; e.currentTarget.setAttribute("aria-pressed", String(preview));
  });
  window.addEventListener("hashchange", save, { once: true });  // leaving the page saves what is left
}

/* ---------- Course: materials (PDF viewer with notes) ---------- */
const matSideHiddenKey = () => `taskdashboard:${MOD.id}:materials_side_hidden`;
const matSideHidden = () => loadPref(matSideHiddenKey(), false);
const matSideToggle = () => {
  const hidden = matSideHidden();
  return `<button class="btn quiet" id="matSideToggle" aria-controls="matSplit" aria-expanded="${!hidden}">${hidden ? "Show sidebar" : "Hide sidebar"}</button>`;
};

const pdfWidthModeKey = () => "taskdashboard:pdf_width_mode";
const getPdfWidthMode = () => localStorage.getItem(pdfWidthModeKey()) || "full";
const pdfWidthGroup = () => {
  const mode = getPdfWidthMode();
  return `<div class="btn-group" id="pdfWidthGroup" role="group" aria-label="PDF reading width">
    <button type="button" class="btn ${mode === "fit" ? "active" : ""}" data-w="fit" title="Fit readable width (1080px)">Fit</button>
    <button type="button" class="btn ${mode === "wide" ? "active" : ""}" data-w="wide" title="Wide width (1500px)">Wide</button>
    <button type="button" class="btn ${mode === "full" ? "active" : ""}" data-w="full" title="Full viewport width (100%)">Full</button>
  </div>`;
};

function applyPdfWidthMode(mode, customW) {
  const group = document.getElementById("pdfWidthGroup");
  if (group) {
    group.querySelectorAll(".btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.w === mode);
    });
  }
  localStorage.setItem(pdfWidthModeKey(), mode);
  if (mode === "full") {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "100%");
    localStorage.removeItem("taskdashboard:pdf_custom_width");
  } else if (mode === "wide") {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "1500px");
    localStorage.removeItem("taskdashboard:pdf_custom_width");
  } else if (mode === "fit") {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "1080px");
    localStorage.removeItem("taskdashboard:pdf_custom_width");
  } else if (mode === "custom" && customW) {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", `${customW}px`);
    localStorage.setItem("taskdashboard:pdf_custom_width", customW);
  }
}

async function viewMaterials(path, q) {
  const c = await api("course");
  let noted = new Set();
  if (MOD.notes) { try { noted = new Set((await api("notes", {}, { fresh: true })).sources); } catch (e) { /* marks are optional */ } }
  const groups = Object.keys(KIND_LABEL).map((k) => [k, c.materials.filter((m) => m.kind === k)]).filter(([, l]) => l.length);
  const noteMark = (m) => (noted.has(m.path) ? ' <span class="sr">(has notes)</span>' : "");
  const side = groups.map(([k, list]) => `<div class="grp">${KIND_LABEL[k]}</div>` +
    list.map((m) => `<a href="${pdfHref(m.path)}" class="${m.path === path ? "on" : ""} ${noted.has(m.path) ? "has-note" : ""}" title="${esc(m.name)}">${esc(m.title)}${noteMark(m)}</a>`).join("")).join("");
  
  const isSideHidden = matSideHidden();
  const sideHtml = `<aside class="side" aria-label="Materials">
    <div class="side-scroll">
      <div class="side-head rail-head" style="margin-bottom:6px">
        <button class="icon-btn" id="sideToggle" aria-expanded="${!isSideHidden}" aria-controls="matSideBody" title="${isSideHidden ? "Show sidebar" : "Hide sidebar"}" aria-label="${isSideHidden ? "Show sidebar" : "Hide sidebar"}">${isSideHidden ? "»" : "«"}</button>
        <span class="lbl" style="font-weight:700">Materials</span>
      </div>
      <div id="matSideBody">
        <input type="search" id="matFilter" placeholder="Filter materials…" aria-label="Filter materials" style="width:100%;margin-bottom:8px">
        <div class="tree" id="matTree">${side || '<div class="muted small" style="padding:8px">No PDFs found.</div>'}</div>
      </div>
    </div>
    <div class="resizer" data-resize="side" title="Drag to resize sidebar (double-click to reset)"></div>
  </aside>`;

  let content;
  if (path) {
    const m = c.materials.find((x) => x.path === path) || { title: path.split("/").pop(), path };
    const file = `raw/${path.split("/").map(enc).join("/")}`;
    const src = `${file}#${q.page ? "page=" + enc(q.page) + "&" : ""}navpanes=0&view=FitH`;
    const topics = c.topics.filter((t) => t.lecture?.path === path || t.tasks.some((x) => x.path === path));
    content = `<section class="content pdfwrap">
      <div class="doc-head">
        <span><b style="color:var(--ink)">${esc(m.title)}</b>${q.page ? ` <span>page ${esc(q.page)}</span>` : ""}</span>
        <span class="row" style="gap:10px">
          ${topics.length ? `<span>Used in ${topics.map((t) => `<a href="#/?t=${enc(t.id)}" title="${esc(t.title)}">topic ${esc(t.id)}</a>`).join(", ")}</span>` : ""}
          ${matSideToggle()}
          ${pdfWidthGroup()}
          ${MOD.notes ? notesToggle() : ""}
          <a href="${file}${q.page ? "#page=" + enc(q.page) : ""}" target="_blank" rel="noopener">Open in a new tab</a>
        </span>
      </div>
      <div class="viewer ${notesHidden() ? "notes-hidden" : ""}" id="viewer">
        <div class="pdf-pane">
          <iframe class="pdf" src="${src}" title="${esc(m.title)}"></iframe>
          <div class="resizer resizer-right" data-resize="pdf" title="Drag to resize middle content (double-click to reset)"></div>
        </div>
        ${MOD.notes ? notesAside() : ""}
      </div>
    </section>`;
  } else {
    const numbered = ["lecture", "sheet", "solution", "tutorial"];
    const nums = [...new Set(c.materials.filter((m) => m.num != null && numbered.includes(m.kind)).map((m) => m.num))].sort((a, b) => a - b);
    const cell = (kind, n) => { const ms = c.materials.filter((x) => x.kind === kind && x.num === n); return ms.length ? ms.map((m) => `<a href="${pdfHref(m.path)}" class="${noted.has(m.path) ? "has-note" : ""}">${esc(m.title)}${noteMark(m)}</a>`).join("<br>") : '<span class="muted">–</span>'; };
    const other = c.materials.filter((m) => !(m.num != null && numbered.includes(m.kind)));
    const kf = q.kind;
    content = `<section class="content">
      <div class="doc-head">
        <h1>Materials</h1>
        <span class="row">${matSideToggle()}</span>
      </div>
      <p class="lead">${c.materials.length} PDFs in this course. Open one to read it${MOD.notes ? " and take notes next to it; notes are saved to your Obsidian vault" : ""}.</p>
      ${nums.length && (!kf || numbered.includes(kf)) ? `<div class="tbl-wrap" style="margin-top:18px"><table><thead><tr><th class="num">Week</th><th>Lecture</th><th>Exercise sheet</th><th>Solution</th><th>Tutorial</th></tr></thead><tbody>
        ${nums.map((n) => `<tr><td class="num muted">${n}</td><td>${cell("lecture", n)}</td><td>${cell("sheet", n)}</td><td>${cell("solution", n)}</td><td>${cell("tutorial", n)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${["exam", "other", ...numbered].map((k) => [k, other.filter((m) => m.kind === k)]).filter(([k, l]) => l.length && (!kf || kf === k)).map(([k, l]) =>
        `<h2>${KIND_LABEL[k]}</h2><ul class="list">${l.map((m) => `<li><a href="${pdfHref(m.path)}" class="${noted.has(m.path) ? "has-note" : ""}">${esc(m.title)}${noteMark(m)}</a><span class="sp"></span><span class="muted small">${bytes(m.size).replace(" ", " ")}</span></li>`).join("")}</ul>`).join("")}
      ${noted.size ? `<p class="muted small" style="margin-top:20px"><span class="has-note"></span> marks files with notes.</p>` : ""}
    </section>`;
  }

  $app.innerHTML = `<div class="split ${isSideHidden ? "side-hidden" : ""}" id="matSplit">${sideHtml}${content}</div>`;

  const wireSide = () => {
    const toggle = () => {
      const split = document.getElementById("matSplit");
      if (!split) return;
      const hidden = !split.classList.contains("side-hidden");
      split.classList.toggle("side-hidden", hidden);
      savePref(matSideHiddenKey(), hidden);
      const topBtn = document.getElementById("matSideToggle");
      if (topBtn) {
        topBtn.textContent = hidden ? "Show sidebar" : "Hide sidebar";
        topBtn.setAttribute("aria-expanded", String(!hidden));
      }
      const sideBtn = document.getElementById("sideToggle");
      if (sideBtn) {
        sideBtn.textContent = hidden ? "»" : "«";
        sideBtn.title = hidden ? "Show sidebar" : "Hide sidebar";
        sideBtn.setAttribute("aria-label", hidden ? "Show sidebar" : "Hide sidebar");
        sideBtn.setAttribute("aria-expanded", String(!hidden));
      }
    };
    document.getElementById("sideToggle")?.addEventListener("click", toggle);
    document.getElementById("matSideToggle")?.addEventListener("click", toggle);
  };
  wireSide();

  const wireWidth = () => {
    const group = document.getElementById("pdfWidthGroup");
    if (!group) return;
    group.querySelectorAll(".btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyPdfWidthMode(btn.dataset.w);
      });
    });
  };
  wireWidth();

  const tree = document.getElementById("matTree");
  const on = tree.querySelector("a.on"), sideEl = tree.closest(".side-scroll") || tree.closest(".side");
  window.scrollTo(0, 0);
  if (on && sideEl) sideEl.scrollTop = on.offsetTop - sideEl.clientHeight / 2;  // scroll only the list, not the page
  document.getElementById("matFilter").oninput = (e) => {
    const v = e.target.value.toLowerCase();
    tree.querySelectorAll("a").forEach((a) => (a.style.display = !v || (a.textContent + a.title).toLowerCase().includes(v) ? "" : "none"));
  };
  if (path && MOD.notes) { wireNotesToggle(); notesPanel(path, (c.materials.find((x) => x.path === path) || {}).title || path.split("/").pop()); }
}

function initLayoutResizers() {
  const railW = localStorage.getItem("taskdashboard:rail_width");
  if (railW) document.documentElement.style.setProperty("--rail-w", `${railW}px`);
  const sideW = localStorage.getItem("taskdashboard:side_width");
  if (sideW) document.documentElement.style.setProperty("--side-w", `${sideW}px`);
  const notesW = localStorage.getItem("taskdashboard:notes_width");
  if (notesW) document.documentElement.style.setProperty("--notes-w", `${notesW}px`);

  const pdfMode = localStorage.getItem("taskdashboard:pdf_width_mode") || "full";
  const pdfCustom = localStorage.getItem("taskdashboard:pdf_custom_width");
  if (pdfMode === "custom" && pdfCustom) {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", `${pdfCustom}px`);
  } else if (pdfMode === "wide") {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "1500px");
  } else if (pdfMode === "fit") {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "1080px");
  } else {
    document.documentElement.style.setProperty("--pdf-wrap-max-w", "100%");
  }

  let activeResizer = null;
  let startX = 0;
  let startW = 0;
  let resizeType = null;

  document.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".resizer");
    if (!handle) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    activeResizer = handle;
    resizeType = handle.dataset.resize;
    startX = e.clientX;

    if (resizeType === "rail") {
      const el = document.querySelector(".rail");
      startW = el ? el.getBoundingClientRect().width : 272;
    } else if (resizeType === "side") {
      const el = document.querySelector(".side");
      startW = el ? el.getBoundingClientRect().width : 272;
    } else if (resizeType === "notes") {
      const el = document.querySelector(".notes");
      startW = el ? el.getBoundingClientRect().width : 380;
    } else if (resizeType === "drawer") {
      const el = document.getElementById("assistantDrawerPanel");
      startW = el ? el.getBoundingClientRect().width : 480;
    } else if (resizeType === "pdf") {
      const el = document.querySelector(".pdf-pane") || document.querySelector(".content.pdfwrap");
      startW = el ? el.getBoundingClientRect().width : 1100;
    }
    document.body.classList.add("is-resizing");
  });

  document.addEventListener("pointermove", (e) => {
    if (!activeResizer) return;
    const dx = e.clientX - startX;
    if (resizeType === "rail") {
      const newW = Math.min(600, Math.max(180, Math.round(startW + dx)));
      document.documentElement.style.setProperty("--rail-w", `${newW}px`);
      localStorage.setItem("taskdashboard:rail_width", newW);
    } else if (resizeType === "side") {
      const newW = Math.min(600, Math.max(180, Math.round(startW + dx)));
      document.documentElement.style.setProperty("--side-w", `${newW}px`);
      localStorage.setItem("taskdashboard:side_width", newW);
    } else if (resizeType === "notes") {
      const newW = Math.min(800, Math.max(260, Math.round(startW - dx)));
      document.documentElement.style.setProperty("--notes-w", `${newW}px`);
      localStorage.setItem("taskdashboard:notes_width", newW);
    } else if (resizeType === "drawer") {
      const newW = Math.min(900, Math.max(300, Math.round(startW - dx)));
      const el = document.getElementById("assistantDrawerPanel");
      if (el) el.style.width = `${newW}px`;
    } else if (resizeType === "pdf") {
      const maxAllowed = window.innerWidth - 60;
      const newW = Math.min(maxAllowed, Math.max(500, Math.round(startW + dx)));
      document.documentElement.style.setProperty("--pdf-wrap-max-w", `${newW}px`);
      localStorage.setItem("taskdashboard:pdf_custom_width", newW);
      localStorage.setItem("taskdashboard:pdf_width_mode", "custom");
      document.querySelectorAll("#pdfWidthGroup .btn").forEach((b) => b.classList.remove("active"));
    }
  });

  function endResize(e) {
    if (!activeResizer) return;
    try { activeResizer.releasePointerCapture(e.pointerId); } catch (_) {}
    activeResizer = null;
    resizeType = null;
    document.body.classList.remove("is-resizing");
  }

  document.addEventListener("pointerup", endResize);
  document.addEventListener("pointercancel", endResize);

  document.addEventListener("dblclick", (e) => {
    const handle = e.target.closest(".resizer");
    if (!handle) return;
    const type = handle.dataset.resize;
    if (type === "rail") {
      document.documentElement.style.removeProperty("--rail-w");
      localStorage.removeItem("taskdashboard:rail_width");
    } else if (type === "side") {
      document.documentElement.style.removeProperty("--side-w");
      localStorage.removeItem("taskdashboard:side_width");
    } else if (type === "notes") {
      document.documentElement.style.removeProperty("--notes-w");
      localStorage.removeItem("taskdashboard:notes_width");
    } else if (type === "pdf") {
      applyPdfWidthMode("full");
    }
  });
}

/* ================================================================
   1. FORMULA & NOTATION REFERENCE HUB (#/formulas)
   ================================================================ */

const ML1_FORMULAS = [
  {
    id: "bayes-rule",
    topic: 1,
    category: "Bayes Decision Theory",
    title: "Bayes Decision Rule & Posterior Probability",
    latex: "P(\\omega_j \\mid \\mathbf{x}) = \\frac{p(\\mathbf{x} \\mid \\omega_j) P(\\omega_j)}{p(\\mathbf{x})} = \\frac{p(\\mathbf{x} \\mid \\omega_j) P(\\omega_j)}{\\sum_{k=1}^C p(\\mathbf{x} \\mid \\omega_k) P(\\omega_k)}",
    rule: "\\text{Decide } \\omega_1 \\text{ if } P(\\omega_1 \\mid \\mathbf{x}) > P(\\omega_2 \\mid \\mathbf{x}) \\iff \\frac{p(\\mathbf{x} \\mid \\omega_1)}{p(\\mathbf{x} \\mid \\omega_2)} > \\frac{P(\\omega_2)}{P(\\omega_1)}",
    intuition: "Combines prior knowledge P(ω) with observed data evidence p(x|ω) to minimize overall classification error probability. The denominator p(x) acts as a normalizing constant so probabilities sum to 1.",
    symbols: [
      { sym: "P(\\omega_j \\mid \\mathbf{x})", dim: "Scalar ∈ [0, 1]", role: "Posterior probability of class ω_j given feature vector x." },
      { sym: "p(\\mathbf{x} \\mid \\omega_j)", dim: "Density ≥ 0", role: "Class-conditional density (likelihood of observing feature x given class ω_j)." },
      { sym: "P(\\omega_j)", dim: "Scalar ∈ [0, 1]", role: "Prior probability of class ω_j before observing any feature measurements." },
      { sym: "p(\\mathbf{x})", dim: "Density > 0", role: "Evidence / total probability density: sum of likelihoods weighted by priors." }
    ],
    trap: "Class-conditional densities p(x|ω) can be greater than 1 because they integrate to 1 over continuous space, unlike discrete probabilities."
  },
  {
    id: "bayes-risk",
    topic: 1,
    category: "Bayes Decision Theory",
    title: "Expected Risk & Zero-One Loss",
    latex: "R(\\alpha_i \\mid \\mathbf{x}) = \\sum_{j=1}^C \\lambda(\\alpha_i \\mid \\omega_j) P(\\omega_j \\mid \\mathbf{x})",
    rule: "\\lambda(\\alpha_i \\mid \\omega_j) = \\begin{cases} 0 & \\text{if } i = j \\text{ (correct)} \\\\ 1 & \\text{if } i \\neq j \\text{ (error)} \\end{cases} \\implies R(\\alpha_i \\mid \\mathbf{x}) = 1 - P(\\omega_i \\mid \\mathbf{x})",
    intuition: "Instead of assuming all errors have equal penalty, expected risk weights errors by a cost matrix λ_ij. Minimizing expected risk with 0-1 loss is mathematically identical to choosing the maximum posterior probability.",
    symbols: [
      { sym: "R(\\alpha_i \\mid \\mathbf{x})", dim: "Scalar ≥ 0", role: "Conditional risk (expected loss) of taking action α_i given observation x." },
      { sym: "\\lambda(\\alpha_i \\mid \\omega_j)", dim: "Matrix C × C", role: "Loss incurred when deciding class i when true state is class j." },
      { sym: "P(\\text{error})", dim: "Scalar ∈ [0, 1]", role: "Bayes error rate: the lowest achievable error rate for the given distributions." }
    ],
    trap: "If loss is asymmetric (e.g. false negative is 10× worse than false positive), the decision threshold shifts away from equal posterior probability."
  },
  {
    id: "gaussian-density",
    topic: 2,
    category: "Gaussian & Binary Densities",
    title: "Multivariate Normal Density & Mahalanobis Distance",
    latex: "p(\\mathbf{x}) = \\frac{1}{(2\\pi)^{d/2} |\\boldsymbol{\\Sigma}|^{1/2}} \\exp\\left(-\\frac{1}{2}(\\mathbf{x} - \\boldsymbol{\\mu})^T \\boldsymbol{\\Sigma}^{-1} (\\mathbf{x} - \\boldsymbol{\\mu})\\right)",
    rule: "r^2 = (\\mathbf{x} - \\boldsymbol{\\mu})^T \\boldsymbol{\\Sigma}^{-1} (\\mathbf{x} - \\boldsymbol{\\mu}) \\quad \\text{(Squared Mahalanobis Distance)}",
    intuition: "Contours of equal probability are ellipsoids centered at μ. The axes of the ellipsoids point along the eigenvectors of the covariance matrix Σ, and axis lengths are proportional to the square root of eigenvalues.",
    symbols: [
      { sym: "\\mathbf{x}", dim: "\\mathbb{R}^d \\text{ vector}", role: "Feature vector of d dimensions." },
      { sym: "\\boldsymbol{\\mu}", dim: "\\mathbb{R}^d \\text{ vector}", role: "Mean vector (center of mass of the Gaussian cluster)." },
      { sym: "\\boldsymbol{\\Sigma}", dim: "d \\times d \\text{ matrix}", role: "Covariance matrix (symmetric and positive semi-definite)." },
      { sym: "|\\boldsymbol{\\Sigma}|", dim: "Scalar > 0", role: "Determinant of covariance matrix, measuring total cluster volume." }
    ],
    trap: "The inverse Σ⁻¹ only exists if Σ is strictly positive definite (full rank). If any eigenvalue is zero, features are collinear."
  },
  {
    id: "discriminant-cases",
    topic: 2,
    category: "Gaussian & Binary Densities",
    title: "Gaussian Discriminants: Linear (LDA) vs Quadratic (QDA)",
    latex: "g_i(\\mathbf{x}) = -\\frac{1}{2}(\\mathbf{x} - \\boldsymbol{\\mu}_i)^T \\boldsymbol{\\Sigma}_i^{-1} (\\mathbf{x} - \\boldsymbol{\\mu}_i) - \\frac{1}{2}\\ln|\\boldsymbol{\\Sigma}_i| + \\ln P(\\omega_i)",
    rule: "\\text{Case 1 and 2: } \\boldsymbol{\\Sigma}_1 = \\boldsymbol{\\Sigma}_2 \\implies \\text{Linear boundary (LDA)}. \\quad \\text{Case 3: } \\boldsymbol{\\Sigma}_1 \\neq \\boldsymbol{\\Sigma}_2 \\implies \\text{Quadratic boundary (QDA)}.",
    intuition: "When covariance matrices are identical, quadratic terms xᵀΣ⁻¹x cancel out in the boundary equation g₁(x) - g₂(x) = 0, producing a planar boundary. When covariances differ, the quadratic terms remain, producing conic sections (parabolas, hyperbolas, ellipses).",
    symbols: [
      { sym: "g_i(\\mathbf{x})", dim: "Scalar", role: "Discriminant function for class i." },
      { sym: "\\mathbf{w}", dim: "\\mathbb{R}^d \\text{ vector}", role: "Normal vector to the linear decision hyperplane: w = Σ⁻¹(μ₁ - μ₂)." },
      { sym: "w_0", dim: "Scalar", role: "Bias threshold shifting the hyperplane along w." }
    ],
    trap: "Equal covariance does NOT imply diagonal covariance. Even with correlation between features, equal covariances yield linear boundaries."
  },
  {
    id: "fisher-discriminant",
    topic: 3,
    category: "Linear Discriminants & Fisher",
    title: "Fisher's Linear Discriminant & Scatter Matrices",
    latex: "J(\\mathbf{w}) = \\frac{\\mathbf{w}^T \\mathbf{S}_B \\mathbf{w}}{\\mathbf{w}^T \\mathbf{S}_W \\mathbf{w}} \\implies \\mathbf{w}^* \\propto \\mathbf{S}_W^{-1} (\\mathbf{m}_1 - \\mathbf{m}_2)",
    rule: "\\mathbf{S}_W = \\sum_{i \\in \\{1,2\\}} \\sum_{\\mathbf{x} \\in \\mathcal{D}_i} (\\mathbf{x} - \\mathbf{m}_i)(\\mathbf{x} - \\mathbf{m}_i)^T, \\quad \\mathbf{S}_B = (\\mathbf{m}_1 - \\mathbf{m}_2)(\\mathbf{m}_1 - \\mathbf{m}_2)^T",
    intuition: "Fisher seeks a 1D projection w that maximizes between-class variance while minimizing within-class variance, ensuring projected class clusters are tight and far apart.",
    symbols: [
      { sym: "J(\\mathbf{w})", dim: "Scalar > 0", role: "Fisher criterion (Rayleigh quotient)." },
      { sym: "\\mathbf{S}_W", dim: "d \\times d \\text{ matrix}", role: "Within-class scatter matrix measuring internal spread within clusters." },
      { sym: "\\mathbf{S}_B", dim: "d \\times d \\text{ matrix}", role: "Between-class scatter matrix of rank 1 in 2-class problems." },
      { sym: "\\mathbf{w}^*", dim: "\\mathbb{R}^d \\text{ vector}", role: "Optimal projection direction vector." }
    ],
    trap: "Fisher does not assume Gaussian distributions to derive w*, but if data are Gaussian with equal covariance, Fisher is optimal and equivalent to LDA."
  },
  {
    id: "svm-primal-dual",
    topic: 4,
    category: "Support Vector Machines",
    title: "Soft-Margin SVM: Primal & Dual Formulations",
    latex: "\\min_{\\mathbf{w}, b, \\boldsymbol{\\xi}} \\frac{1}{2}\\|\\mathbf{w}\\|^2 + C \\sum_{i=1}^N \\xi_i \\quad \\text{s.t.} \\quad y_i(\\mathbf{w}^T \\mathbf{x}_i + b) \\ge 1 - \\xi_i, \\; \\xi_i \\ge 0",
    rule: "\\max_{\\boldsymbol{\\alpha}} \\sum_{i=1}^N \\alpha_i - \\frac{1}{2}\\sum_{i=1}^N\\sum_{j=1}^N \\alpha_i \\alpha_j y_i y_j (\\mathbf{x}_i^T \\mathbf{x}_j) \\quad \\text{s.t.} \\quad 0 \\le \\alpha_i \\le C, \\; \\sum_{i=1}^N \\alpha_i y_i = 0",
    intuition: "Maximizes the geometric margin 2/||w|| while penalizing points that violate the margin by slack ξ_i weighted by C. The dual depends only on pairwise inner products x_iᵀx_j, enabling the kernel trick.",
    symbols: [
      { sym: "\\mathbf{w}", dim: "\\mathbb{R}^d \\text{ vector}", role: "Normal vector to separating hyperplane: w = ∑ α_i y_i x_i." },
      { sym: "C", dim: "Scalar > 0", role: "Regularization trade-off: large C penalizes errors heavily (narrower margin, less tolerant)." },
      { sym: "\\xi_i", dim: "Scalar ≥ 0", role: "Slack variable: distance point x_i penetrates into or across the margin gutter." },
      { sym: "\\alpha_i", dim: "Scalar ∈ [0, C]", role: "Lagrange multiplier for data point i." }
    ],
    trap: "Points with α_i = 0 have no influence on the decision boundary. Only support vectors (α_i > 0) determine the model!"
  },
  {
    id: "svm-kkt",
    topic: 4,
    category: "Support Vector Machines",
    title: "KKT Conditions & Three Types of Points in SVM",
    latex: "\\alpha_i [y_i(\\mathbf{w}^T \\mathbf{x}_i + b) - 1 + \\xi_i] = 0 \\quad \\text{and} \\quad (C - \\alpha_i)\\xi_i = 0",
    rule: "\\begin{cases} \\alpha_i = 0 & \\implies \\xi_i = 0, \\; y_i f(\\mathbf{x}_i) > 1 & \\text{(Correctly classified outside margin)} \\\\ 0 < \\alpha_i < C & \\implies \\xi_i = 0, \\; y_i f(\\mathbf{x}_i) = 1 & \\text{(Free support vector on margin gutter)} \\\\ \\alpha_i = C & \\implies \\xi_i > 0, \\; y_i f(\\mathbf{x}_i) \\le 1 & \\text{(Bounded support vector inside margin / error)} \\end{cases}",
    intuition: "Karush-Kuhn-Tucker (KKT) complementary slackness conditions govern the exact behavior of every training point: whether it is ignored, defines the margin boundary, or violates the margin.",
    symbols: [
      { sym: "y_i f(\\mathbf{x}_i)", dim: "Scalar", role: "Functional margin: ≥ 1 means correctly classified on or outside margin." },
      { sym: "b", dim: "Scalar", role: "Hyperplane bias: solved using any free support vector where 0 < α_k < C." }
    ],
    trap: "Do not compute bias b using a bounded support vector (α_i = C) because its slack ξ_i is unknown and non-zero!"
  },
  {
    id: "mercer-kernels",
    topic: 5,
    category: "Kernel Methods",
    title: "The Kernel Trick & Mercer's Theorem",
    latex: "k(\\mathbf{x}, \\mathbf{z}) = \\langle \\phi(\\mathbf{x}), \\phi(\\mathbf{z}) \\rangle, \\quad K_{ij} = k(\\mathbf{x}_i, \\mathbf{x}_j) \\succeq 0",
    rule: "k_{\\text{poly}}(\\mathbf{x}, \\mathbf{z}) = (\\mathbf{x}^T \\mathbf{z} + c)^d, \\quad k_{\\text{rbf}}(\\mathbf{x}, \\mathbf{z}) = \\exp(-\\gamma \\|\\mathbf{x} - \\mathbf{z}\\|^2) = \\exp\\left(-\\frac{\\|\\mathbf{x} - \\mathbf{z}\\|^2}{2\\sigma^2}\\right)",
    intuition: "Maps low-dimensional input vectors x into high-dimensional (or infinite-dimensional) feature space φ(x) implicitly, without ever computing coordinates in feature space directly.",
    symbols: [
      { sym: "k(\\mathbf{x}, \\mathbf{z})", dim: "Scalar", role: "Kernel function measuring similarity between x and z." },
      { sym: "\\phi(\\mathbf{x})", dim: "\\text{Hilbert space vector}", role: "Nonlinear feature map." },
      { sym: "\\mathbf{K}", dim: "N \\times N \\text{ matrix}", role: "Gram matrix: symmetric and positive semi-definite (all eigenvalues ≥ 0)." },
      { sym: "\\gamma", dim: "Scalar > 0", role: "RBF kernel spread parameter: large γ causes narrow peaks (overfitting risks)." }
    ],
    trap: "Not all similarity functions are valid kernels. A kernel must produce a positive semi-definite Gram matrix for ANY dataset."
  },
  {
    id: "pca-variance",
    topic: 6,
    category: "Dimensionality Reduction & PCA",
    title: "Principal Component Analysis & Eigenvalue Spectrum",
    latex: "\\mathbf{S} \\mathbf{u}_i = \\lambda_i \\mathbf{u}_i, \\quad \\mathbf{S} = \\frac{1}{N}\\sum_{i=1}^N (\\mathbf{x}_i - \\bar{\\mathbf{x}})(\\mathbf{x}_i - \\bar{\\mathbf{x}})^T",
    rule: "\\text{Variance Explained Ratio: } \\frac{\\sum_{i=1}^k \\lambda_i}{\\sum_{j=1}^d \\lambda_j} = \\frac{\\sum_{i=1}^k \\lambda_i}{\\mathrm{Tr}(\\mathbf{S})}, \\quad \\text{Reconstruction Error: } E_k = \\sum_{j=k+1}^d \\lambda_j",
    intuition: "PCA projects data onto orthogonal axes that maximize sample variance, equivalent to minimizing squared reconstruction error. The trace of covariance S is the total variance in the dataset.",
    symbols: [
      { sym: "\\mathbf{S}", dim: "d \\times d \\text{ matrix}", role: "Sample covariance matrix." },
      { sym: "\\mathbf{u}_i", dim: "\\mathbb{R}^d \\text{ vector}", role: "Eigenvector of unit norm: principal axis direction." },
      { sym: "\\lambda_i", dim: "Scalar ≥ 0", role: "Eigenvalue: variance of data projected along principal axis u_i." },
      { sym: "\\mathrm{Tr}(\\mathbf{S})", dim: "Scalar ≥ 0", role: "Trace of S: sum of diagonal elements, equal to sum of all eigenvalues." }
    ],
    trap: "PCA is sensitive to feature scaling. If one feature has variance 1000 and another 1, PCA will align purely with the first unless features are standardized."
  }
];

async function viewFormulas(_, q = {}) {
  document.title = "Formulas & Notation – TaskDashboard";
  const activeCat = q.cat || "all";
  const searchTerm = (q.q || "").toLowerCase().trim();

  function renderTex(latex, displayMode = true) {
    if (!latex) return "";
    if (window.katex) {
      try {
        return katex.renderToString(latex, { displayMode, throwOnError: false });
      } catch (_) {}
    }
    return esc(latex);
  }

  const categories = ["all", "Bayes Decision Theory", "Gaussian & Binary Densities", "Linear Discriminants & Fisher", "Support Vector Machines", "Kernel Methods", "Dimensionality Reduction & PCA"];

  const filtered = ML1_FORMULAS.filter(f => {
    if (activeCat !== "all" && f.category !== activeCat) return false;
    if (!searchTerm) return true;
    const hay = (f.title + " " + f.category + " " + f.intuition + " " + (f.trap || "") + " " + f.symbols.map(s => s.role + " " + s.sym).join(" ")).toLowerCase();
    return hay.includes(searchTerm);
  });

  const catTabsHtml = categories.map(c => `
    <button type="button" class="tab-btn ${activeCat === c ? "on" : ""}" data-cat="${esc(c)}">${c === "all" ? "All Topics" : esc(c)}</button>
  `).join("");

  $app.innerHTML = `
    <div class="page formulas-page">
      <div class="formulas-head">
        <div>
          <h1>📐 Formulas &amp; Notation Reference Hub</h1>
          <p class="lead">Core Machine Learning 1 mathematical formulations, intuition, dimensional shapes, and common exam traps.</p>
        </div>
        <div class="formulas-search-box">
          <input type="search" id="formulaSearchInput" placeholder="Filter by formula, variable, or keyword (e.g. Bayes, scatter, alpha, KKT)..." value="${esc(q.q || "")}">
        </div>
      </div>

      <div class="tabs formulas-tabs" id="formulaCatTabs">
        ${catTabsHtml}
      </div>

      <p class="muted small">${filtered.length} formula${filtered.length === 1 ? "" : "s"} shown</p>

      <div class="formulas-grid">
        ${filtered.map(f => `
          <article class="formula-card card" id="f-${f.id}">
            <div class="formula-card-head">
              <span class="badge b-T${f.topic}">Topic ${f.topic}</span>
              <span class="formula-category muted small">${esc(f.category)}</span>
              <span class="sp"></span>
              <a href="#/practice/${f.topic}" class="small">Practise Topic ${f.topic} →</a>
            </div>

            <h2 class="formula-title">${esc(f.title)}</h2>

            <div class="formula-latex-box">
              ${renderTex(f.latex, true)}
            </div>

            ${f.rule ? `
              <div class="formula-rule-box">
                <span class="rule-label">Decision Rule / Formulation:</span>
                <div>${renderTex(f.rule, true)}</div>
              </div>
            ` : ""}

            <div class="formula-intuition">
              <b>Intuition:</b> ${esc(f.intuition)}
            </div>

            <details class="formula-symbols-details">
              <summary><b>🔍 Symbol &amp; Dimension Inspector (${f.symbols.length} variables)</b></summary>
              <div class="tbl-wrap" style="margin-top:8px">
                <table class="symbols-table">
                  <thead>
                    <tr><th>Symbol</th><th>Dimension / Type</th><th>Mathematical Role &amp; Meaning</th></tr>
                  </thead>
                  <tbody>
                    ${f.symbols.map(s => `
                      <tr>
                        <td class="mono"><code>${renderTex(s.sym, false)}</code></td>
                        <td><span class="badge">${renderTex(s.dim, false)}</span></td>
                        <td>${esc(s.role)}</td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            </details>

            ${f.trap ? `
              <div class="formula-trap-callout">
                <span class="trap-icon" aria-hidden="true">⚠️</span>
                <div><b>Exam Trap to Watch:</b> ${esc(f.trap)}</div>
              </div>
            ` : ""}
          </article>
        `).join("") || '<div class="empty">No matching formulas found. Try another search term.</div>'}
      </div>
    </div>
  `;

  // Wire search input
  const searchInp = document.getElementById("formulaSearchInput");
  searchInp?.addEventListener("input", (e) => {
    const val = e.target.value;
    const url = new URLSearchParams(location.hash.split("?")[1] || "");
    if (val) url.set("q", val); else url.delete("q");
    if (activeCat && activeCat !== "all") url.set("cat", activeCat);
    location.hash = "#/formulas" + (url.toString() ? "?" + url.toString() : "");
  });

  // Wire category tabs
  document.getElementById("formulaCatTabs")?.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const cat = btn.dataset.cat;
      const url = new URLSearchParams(location.hash.split("?")[1] || "");
      if (cat && cat !== "all") url.set("cat", cat); else url.delete("cat");
      if (searchInp?.value) url.set("q", searchInp.value);
      location.hash = "#/formulas" + (url.toString() ? "?" + url.toString() : "");
    });
  });

  if (window.renderMathInElement) {
    try { window.renderMathInElement($app); } catch (e) {}
  }
}

/* ================================================================
   2. INTERACTIVE 2D DECISION PLAYGROUND (#/playground)
   ================================================================ */

let playDataset = [];
let playClassifier = "knn"; // "knn", "lda", "qda", "svm_lin", "svm_rbf"
let playParams = { k: 3, C: 1.0, gamma: 0.5 };
let playTool = "c1"; // "c1" (Blue), "c2" (Red), "drag"
let draggedPoint = null;

function generatePlayDataset(type) {
  const pts = [];
  function randn() {
    let u = 0, v = 0;
    while(u === 0) u = Math.random();
    while(v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  if (type === "separable") {
    for (let i = 0; i < 16; i++) pts.push({ x: -2.0 + randn() * 0.7, y: -1.4 + randn() * 0.7, label: 1 });
    for (let i = 0; i < 16; i++) pts.push({ x: 2.0 + randn() * 0.7, y: 1.4 + randn() * 0.7, label: -1 });
  } else if (type === "overlapping") {
    for (let i = 0; i < 22; i++) pts.push({ x: -1.0 + randn() * 1.1, y: -0.6 + randn() * 1.1, label: 1 });
    for (let i = 0; i < 22; i++) pts.push({ x: 1.0 + randn() * 1.1, y: 0.6 + randn() * 1.1, label: -1 });
  } else if (type === "concentric") {
    for (let i = 0; i < 16; i++) {
      const th = Math.random() * 2 * Math.PI, r = 1.2 + randn() * 0.25;
      pts.push({ x: r * Math.cos(th), y: r * Math.sin(th), label: 1 });
    }
    for (let i = 0; i < 24; i++) {
      const th = Math.random() * 2 * Math.PI, r = 3.2 + randn() * 0.3;
      pts.push({ x: r * Math.cos(th), y: r * Math.sin(th), label: -1 });
    }
  } else if (type === "xor") {
    for (let i = 0; i < 10; i++) pts.push({ x: 2.0 + randn() * 0.6, y: 2.0 + randn() * 0.6, label: 1 });
    for (let i = 0; i < 10; i++) pts.push({ x: -2.0 + randn() * 0.6, y: -2.0 + randn() * 0.6, label: 1 });
    for (let i = 0; i < 10; i++) pts.push({ x: -2.0 + randn() * 0.6, y: 2.0 + randn() * 0.6, label: -1 });
    for (let i = 0; i < 10; i++) pts.push({ x: 2.0 + randn() * 0.6, y: -2.0 + randn() * 0.6, label: -1 });
  }
  return pts;
}

function trainPlaygroundClassifier(pts, clf, params) {
  if (!pts.length) return { predict: () => 0, info: "Add points to begin." };

  const c1 = pts.filter(p => p.label === 1);
  const c2 = pts.filter(p => p.label === -1);

  if (clf === "knn") {
    const k = Math.min(pts.length, Math.max(1, params.k % 2 === 0 ? params.k + 1 : params.k));
    return {
      predict: (x, y) => {
        const dists = pts.map(p => ({ d: (p.x - x) ** 2 + (p.y - y) ** 2, l: p.label }));
        dists.sort((a, b) => a.d - b.d);
        let score = 0;
        for (let i = 0; i < k; i++) score += dists[i].l;
        return score;
      },
      supportVectors: [],
      info: `k-NN (k = ${k}): Majority vote of nearest ${k} neighbors in Euclidean space.`
    };
  }

  if (clf === "lda") {
    if (!c1.length || !c2.length) return { predict: () => (c1.length ? 1 : -1), supportVectors: [], info: "Need points from both classes for LDA." };
    const m1 = [c1.reduce((s, p) => s + p.x, 0) / c1.length, c1.reduce((s, p) => s + p.y, 0) / c1.length];
    const m2 = [c2.reduce((s, p) => s + p.x, 0) / c2.length, c2.reduce((s, p) => s + p.y, 0) / c2.length];
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of c1) { sxx += (p.x - m1[0]) ** 2; sxy += (p.x - m1[0]) * (p.y - m1[1]); syy += (p.y - m1[1]) ** 2; }
    for (const p of c2) { sxx += (p.x - m2[0]) ** 2; sxy += (p.x - m2[0]) * (p.y - m2[1]); syy += (p.y - m2[1]) ** 2; }
    const denom = Math.max(1, pts.length - 2);
    sxx = sxx / denom + 0.05; syy = syy / denom + 0.05; sxy = sxy / denom;
    const det = sxx * syy - sxy * sxy;
    const invXX = syy / det, invXY = -sxy / det, invYY = sxx / det;
    const diff = [m1[0] - m2[0], m1[1] - m2[1]];
    const w = [invXX * diff[0] + invXY * diff[1], invXY * diff[0] + invYY * diff[1]];
    const mid = [(m1[0] + m2[0]) / 2, (m1[1] + m2[1]) / 2];
    const w0 = -(w[0] * mid[0] + w[1] * mid[1]) + Math.log(c1.length / c2.length);
    return {
      predict: (x, y) => w[0] * x + w[1] * y + w0,
      supportVectors: [],
      margin: 2 / Math.sqrt(w[0] * w[0] + w[1] * w[1] + 1e-6),
      info: `Bayes Linear Discriminant (LDA): Assumes equal covariance Σ₁ = Σ₂. Boundary is a straight hyperplane.`
    };
  }

  if (clf === "qda") {
    if (c1.length < 2 || c2.length < 2) return { predict: () => (c1.length ? 1 : -1), supportVectors: [], info: "Need ≥ 2 points per class for QDA." };
    const m1 = [c1.reduce((s, p) => s + p.x, 0) / c1.length, c1.reduce((s, p) => s + p.y, 0) / c1.length];
    const m2 = [c2.reduce((s, p) => s + p.x, 0) / c2.length, c2.reduce((s, p) => s + p.y, 0) / c2.length];
    function getCov(cls, m) {
      let xx = 0, xy = 0, yy = 0;
      for (const p of cls) { xx += (p.x - m[0]) ** 2; xy += (p.x - m[0]) * (p.y - m[1]); yy += (p.y - m[1]) ** 2; }
      const N = cls.length - 1 || 1;
      xx = xx / N + 0.08; yy = yy / N + 0.08; xy = xy / N;
      const det = xx * yy - xy * xy;
      return { invXX: yy / det, invXY: -xy / det, invYY: xx / det, logDet: Math.log(Math.max(1e-4, det)) };
    }
    const s1 = getCov(c1, m1), s2 = getCov(c2, m2);
    const p1 = Math.log(c1.length / pts.length), p2 = Math.log(c2.length / pts.length);
    return {
      predict: (x, y) => {
        const d1x = x - m1[0], d1y = y - m1[1];
        const maha1 = d1x * (s1.invXX * d1x + s1.invXY * d1y) + d1y * (s1.invXY * d1x + s1.invYY * d1y);
        const g1 = -0.5 * maha1 - 0.5 * s1.logDet + p1;
        const d2x = x - m2[0], d2y = y - m2[1];
        const maha2 = d2x * (s2.invXX * d2x + s2.invXY * d2y) + d2y * (s2.invXY * d2x + s2.invYY * d2y);
        const g2 = -0.5 * maha2 - 0.5 * s2.logDet + p2;
        return g1 - g2;
      },
      supportVectors: [],
      info: `Bayes Quadratic Discriminant (QDA): Unequal covariances Σ₁ ≠ Σ₂. Quadratic boundary (curves/ellipses).`
    };
  }

  if (clf === "svm_lin") {
    let w = [0, 0], b = 0;
    const lr = 0.01, C = params.C || 1.0;
    for (let iter = 0; iter < 300; iter++) {
      for (const p of pts) {
        const margin = p.label * (w[0] * p.x + w[1] * p.y + b);
        if (margin < 1) {
          w[0] = w[0] * (1 - 0.01) + lr * C * p.label * p.x;
          w[1] = w[1] * (1 - 0.01) + lr * C * p.label * p.y;
          b = b + lr * C * p.label;
        } else {
          w[0] *= (1 - 0.01);
          w[1] *= (1 - 0.01);
        }
      }
    }
    const norm = Math.sqrt(w[0] * w[0] + w[1] * w[1]) || 1e-6;
    const svs = pts.filter(p => p.label * (w[0] * p.x + w[1] * p.y + b) <= 1.05);
    return {
      predict: (x, y) => w[0] * x + w[1] * y + b,
      supportVectors: svs,
      marginWidth: 2 / norm,
      info: `Linear SVM (C = ${C.toFixed(1)}): Maximizes margin 2/||w|| = ${(2 / norm).toFixed(2)}. ${svs.length} support vectors on/violating margin.`
    };
  }

  if (clf === "svm_rbf") {
    const gamma = params.gamma || 0.5, C = params.C || 1.0;
    const N = pts.length;
    const alpha = new Float32Array(N);
    const K = [];
    for (let i = 0; i < N; i++) {
      K[i] = new Float32Array(N);
      for (let j = 0; j < N; j++) {
        const distSq = (pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2;
        K[i][j] = Math.exp(-gamma * distSq);
      }
    }
    for (let iter = 0; iter < 120; iter++) {
      for (let i = 0; i < N; i++) {
        let u = 0;
        for (let j = 0; j < N; j++) u += alpha[j] * pts[j].label * K[i][j];
        const error = pts[i].label * u - 1;
        alpha[i] = Math.max(0, Math.min(C, alpha[i] - 0.02 * error));
      }
    }
    const svIndices = [];
    for (let i = 0; i < N; i++) if (alpha[i] > 1e-3) svIndices.push(i);
    const svs = svIndices.map(i => pts[i]);
    let b = 0;
    if (svIndices.length) {
      let bSum = 0;
      for (const idx of svIndices) {
        let u = 0;
        for (let j = 0; j < N; j++) u += alpha[j] * pts[j].label * K[idx][j];
        bSum += pts[idx].label - u;
      }
      b = bSum / svIndices.length;
    }
    return {
      predict: (x, y) => {
        let score = b;
        for (const idx of svIndices) {
          const distSq = (pts[idx].x - x) ** 2 + (pts[idx].y - y) ** 2;
          score += alpha[idx] * pts[idx].label * Math.exp(-gamma * distSq);
        }
        return score;
      },
      supportVectors: svs,
      info: `Kernel RBF SVM (γ = ${gamma.toFixed(2)}, C = ${C.toFixed(1)}): Implicit infinite-dimensional feature map. ${svs.length} support vectors.`
    };
  }

  return { predict: () => 0, supportVectors: [], info: "" };
}

async function viewPlayground() {
  document.title = "2D Decision Playground – TaskDashboard";
  if (!playDataset.length) {
    playDataset = generatePlayDataset("separable");
  }

  $app.innerHTML = `
    <div class="page playground-page">
      <div class="playground-head">
        <div>
          <h1>🧪 2D Decision Boundary Playground</h1>
          <p class="lead">Interactive visual exploration of machine learning classifiers, decision boundaries, margins, and support vectors in real time.</p>
        </div>
      </div>

      <div class="playground-layout">
        <div class="playground-canvas-col">
          <div class="playground-canvas-card card">
            <div class="canvas-top-bar">
              <span id="playInfoBanner" class="canvas-info-banner">Loading classifier…</span>
              <span class="sp"></span>
              <span class="canvas-hint muted small">Click canvas to add point · Drag point to move</span>
            </div>
            <div class="canvas-wrap">
              <canvas id="playCanvas" width="580" height="460"></canvas>
            </div>
            <div class="canvas-legend">
              <span class="legend-item"><span class="legend-dot c1"></span> Class 1 (+1 Blue)</span>
              <span class="legend-item"><span class="legend-dot c2"></span> Class 2 (−1 Red)</span>
              <span class="legend-item"><span class="legend-ring"></span> Support Vector</span>
              <span class="legend-item"><span class="legend-line"></span> Decision Boundary</span>
            </div>
          </div>
        </div>

        <div class="playground-controls-col">
          <div class="card playground-panel">
            <h3>⚙️ Controls &amp; Datasets</h3>

            <div class="ctrl-group">
              <label class="ctrl-label">Preset Dataset</label>
              <div class="btn-group-wrap">
                <button type="button" class="btn quiet small ds-btn" data-ds="separable">Separable</button>
                <button type="button" class="btn quiet small ds-btn" data-ds="overlapping">Overlapping</button>
                <button type="button" class="btn quiet small ds-btn" data-ds="concentric">Concentric</button>
                <button type="button" class="btn quiet small ds-btn" data-ds="xor">XOR Problem</button>
                <button type="button" class="btn quiet small" id="clearPointsBtn">Clear</button>
              </div>
            </div>

            <div class="ctrl-group">
              <label class="ctrl-label">Click Tool</label>
              <div class="btn-group-wrap">
                <button type="button" class="btn small tool-btn ${playTool === "c1" ? "primary" : "quiet"}" data-tool="c1">+ Class 1 (Blue)</button>
                <button type="button" class="btn small tool-btn ${playTool === "c2" ? "primary" : "quiet"}" data-tool="c2">+ Class 2 (Red)</button>
              </div>
            </div>

            <div class="ctrl-group">
              <label class="ctrl-label">Classifier Model</label>
              <select id="clfSelect" class="input" style="width:100%">
                <option value="knn" ${playClassifier === "knn" ? "selected" : ""}>k-Nearest Neighbors (k-NN)</option>
                <option value="lda" ${playClassifier === "lda" ? "selected" : ""}>Bayes Linear Classifier (LDA)</option>
                <option value="qda" ${playClassifier === "qda" ? "selected" : ""}>Bayes Quadratic Classifier (QDA)</option>
                <option value="svm_lin" ${playClassifier === "svm_lin" ? "selected" : ""}>Linear SVM (Soft Margin)</option>
                <option value="svm_rbf" ${playClassifier === "svm_rbf" ? "selected" : ""}>Kernel RBF SVM (Nonlinear)</option>
              </select>
            </div>

            <div id="dynamicSliders" class="ctrl-group"></div>

            <div class="metrics-card">
              <h4>📊 Model Metrics</h4>
              <div class="metrics-grid">
                <div class="metric-item">
                  <span class="metric-val" id="accVal">--%</span>
                  <span class="metric-lbl">Training Accuracy</span>
                </div>
                <div class="metric-item">
                  <span class="metric-val" id="svVal">--</span>
                  <span class="metric-lbl">Support Vectors</span>
                </div>
                <div class="metric-item">
                  <span class="metric-val" id="ptsVal">${playDataset.length}</span>
                  <span class="metric-lbl">Total Points</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const canvas = document.getElementById("playCanvas");
  const ctx = canvas.getContext("2d");

  function toScreen(x, y) {
    const w = canvas.width, h = canvas.height;
    return {
      px: ((x + 5) / 10) * w,
      py: h - ((y + 5) / 10) * h
    };
  }

  function toMath(px, py) {
    const w = canvas.width, h = canvas.height;
    return {
      x: (px / w) * 10 - 5,
      y: (1 - py / h) * 10 - 5
    };
  }

  function updateDynamicSliders() {
    const container = document.getElementById("dynamicSliders");
    if (!container) return;
    if (playClassifier === "knn") {
      container.innerHTML = `
        <label class="ctrl-label">Neighbors k: <b id="kVal">${playParams.k}</b></label>
        <input type="range" id="kSlider" min="1" max="15" step="2" value="${playParams.k}" style="width:100%">
      `;
      container.querySelector("#kSlider").oninput = (e) => {
        playParams.k = parseInt(e.target.value, 10);
        document.getElementById("kVal").textContent = playParams.k;
        redraw();
      };
    } else if (playClassifier === "svm_lin") {
      container.innerHTML = `
        <label class="ctrl-label">Penalty C: <b id="cVal">${playParams.C.toFixed(1)}</b></label>
        <input type="range" id="cSlider" min="0.1" max="10" step="0.2" value="${playParams.C}" style="width:100%">
      `;
      container.querySelector("#cSlider").oninput = (e) => {
        playParams.C = parseFloat(e.target.value);
        document.getElementById("cVal").textContent = playParams.C.toFixed(1);
        redraw();
      };
    } else if (playClassifier === "svm_rbf") {
      container.innerHTML = `
        <label class="ctrl-label">Kernel spread γ: <b id="gammaVal">${playParams.gamma.toFixed(2)}</b></label>
        <input type="range" id="gammaSlider" min="0.05" max="3.0" step="0.05" value="${playParams.gamma}" style="width:100%">
        <label class="ctrl-label" style="margin-top:6px">Penalty C: <b id="cVal">${playParams.C.toFixed(1)}</b></label>
        <input type="range" id="cSlider" min="0.1" max="10" step="0.2" value="${playParams.C}" style="width:100%">
      `;
      container.querySelector("#gammaSlider").oninput = (e) => {
        playParams.gamma = parseFloat(e.target.value);
        document.getElementById("gammaVal").textContent = playParams.gamma.toFixed(2);
        redraw();
      };
      container.querySelector("#cSlider").oninput = (e) => {
        playParams.C = parseFloat(e.target.value);
        document.getElementById("cVal").textContent = playParams.C.toFixed(1);
        redraw();
      };
    } else {
      container.innerHTML = "";
    }
  }

  function redraw() {
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const model = trainPlaygroundClassifier(playDataset, playClassifier, playParams);
    document.getElementById("playInfoBanner").textContent = model.info;

    // 1. Draw decision region heatmap
    const step = 8;
    for (let py = 0; py < H; py += step) {
      for (let px = 0; px < W; px += step) {
        const { x, y } = toMath(px + step / 2, py + step / 2);
        const score = model.predict(x, y);
        if (score > 0) {
          ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
        } else if (score < 0) {
          ctx.fillStyle = "rgba(239, 68, 68, 0.12)";
        } else {
          ctx.fillStyle = "transparent";
        }
        ctx.fillRect(px, py, step, step);
      }
    }

    // 2. Draw subtle axes
    const origin = toScreen(0, 0);
    ctx.strokeStyle = "rgba(128, 128, 128, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, origin.py); ctx.lineTo(W, origin.py);
    ctx.moveTo(origin.px, 0); ctx.lineTo(origin.px, H);
    ctx.stroke();

    // 3. Draw decision boundary contour
    ctx.strokeStyle = "var(--ink, #1e293b)";
    ctx.lineWidth = 2.5;
    for (let py = 0; py < H; py += 4) {
      for (let px = 0; px < W; px += 4) {
        const m1 = toMath(px, py), m2 = toMath(px + 4, py), m3 = toMath(px, py + 4);
        const s1 = model.predict(m1.x, m1.y);
        const s2 = model.predict(m2.x, m2.y);
        const s3 = model.predict(m3.x, m3.y);
        if ((s1 > 0 && s2 <= 0) || (s1 <= 0 && s2 > 0) || (s1 > 0 && s3 <= 0) || (s1 <= 0 && s3 > 0)) {
          ctx.fillStyle = "rgba(15, 23, 42, 0.8)";
          ctx.fillRect(px, py, 3, 3);
        }
      }
    }

    // 4. Draw support vector highlights
    const svSet = new Set(model.supportVectors || []);
    for (const p of playDataset) {
      if (svSet.has(p)) {
        const { px, py } = toScreen(p.x, p.y);
        ctx.beginPath();
        ctx.arc(px, py, 11, 0, 2 * Math.PI);
        ctx.strokeStyle = "rgba(234, 179, 8, 0.9)";
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }

    // 5. Draw data points
    for (const p of playDataset) {
      const { px, py } = toScreen(p.x, p.y);
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, 2 * Math.PI);
      ctx.fillStyle = p.label === 1 ? "#2563eb" : "#dc2626";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 6. Calculate accuracy
    if (playDataset.length) {
      let correct = 0;
      for (const p of playDataset) {
        const pred = model.predict(p.x, p.y);
        if ((pred >= 0 && p.label === 1) || (pred < 0 && p.label === -1)) correct++;
      }
      document.getElementById("accVal").textContent = Math.round((correct / playDataset.length) * 100) + "%";
      document.getElementById("svVal").textContent = (model.supportVectors || []).length || "--";
      document.getElementById("ptsVal").textContent = playDataset.length;
    }
  }

  updateDynamicSliders();
  redraw();

  // Mouse canvas interaction
  canvas.onmousedown = (e) => {
    const rect = canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (canvas.height / rect.height);

    // Check if clicked near an existing point to drag
    let found = null;
    for (const p of playDataset) {
      const { px, py } = toScreen(p.x, p.y);
      if ((px - cx) ** 2 + (py - cy) ** 2 < 144) {
        found = p;
        break;
      }
    }

    if (found) {
      draggedPoint = found;
    } else {
      const { x, y } = toMath(cx, cy);
      const label = playTool === "c1" ? 1 : -1;
      playDataset.push({ x, y, label });
      redraw();
    }
  };

  canvas.onmousemove = (e) => {
    if (!draggedPoint) return;
    const rect = canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (canvas.height / rect.height);
    const { x, y } = toMath(cx, cy);
    draggedPoint.x = Math.max(-4.8, Math.min(4.8, x));
    draggedPoint.y = Math.max(-4.8, Math.min(4.8, y));
    redraw();
  };

  window.onmouseup = () => { draggedPoint = null; };

  // Context menu on canvas point removes it
  canvas.oncontextmenu = (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (canvas.height / rect.height);
    const idx = playDataset.findIndex(p => {
      const { px, py } = toScreen(p.x, p.y);
      return (px - cx) ** 2 + (py - cy) ** 2 < 144;
    });
    if (idx !== -1) {
      playDataset.splice(idx, 1);
      redraw();
    }
  };

  // Wire buttons
  document.querySelectorAll(".ds-btn").forEach(btn => {
    btn.onclick = () => {
      playDataset = generatePlayDataset(btn.dataset.ds);
      redraw();
    };
  });

  document.getElementById("clearPointsBtn").onclick = () => {
    playDataset = [];
    redraw();
  };

  document.querySelectorAll(".tool-btn").forEach(btn => {
    btn.onclick = () => {
      playTool = btn.dataset.tool;
      document.querySelectorAll(".tool-btn").forEach(b => {
        b.classList.toggle("primary", b === btn);
        b.classList.toggle("quiet", b !== btn);
      });
    };
  });

  document.getElementById("clfSelect").onchange = (e) => {
    playClassifier = e.target.value;
    updateDynamicSliders();
    redraw();
  };
}

/* ================================================================
   3. MOCK EXAM SIMULATOR (#/mock)
   ================================================================ */

let activeExamSession = null;
let examTimerInterval = null;

function loadSavedExamSession() {
  try {
    const raw = localStorage.getItem(`taskdashboard:mock_exam:${MOD ? MOD.id : "ml1"}`);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return null;
}

function saveActiveExamSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(`taskdashboard:mock_exam:${MOD ? MOD.id : "ml1"}`);
    } else {
      localStorage.setItem(`taskdashboard:mock_exam:${MOD ? MOD.id : "ml1"}`, JSON.stringify(session));
    }
  } catch (_) {}
}

async function viewMockExam(rest, q = {}) {
  document.title = "Mock Exam Simulator – TaskDashboard";
  const course = await api("course");
  const allExercises = [];
  for (const t of course.topics || []) {
    for (const ex of t.tasks || []) {
      allExercises.push({
        topic: t.id,
        topicTitle: t.title,
        num: ex.num || ex.label,
        title: ex.title || ex.label,
        path: ex.path
      });
    }
  }

  // Load detailed exercise contents for practice items
  let exerciseDetails = {};
  try {
    for (const t of course.topics || []) {
      const details = await api("exercises", { topic: t.id }).catch(() => null);
      if (details && details.exercises) {
        for (const item of details.exercises) {
          item.topic = t.id;
          exerciseDetails[`${t.id}:${item.num}`] = item;
        }
      }
    }
  } catch (_) {}

  // Check if there is an ongoing or completed exam session
  if (!activeExamSession) {
    activeExamSession = loadSavedExamSession();
  }

  // Repair missing solutions on existing saved sessions
  if (activeExamSession && activeExamSession.questions) {
    for (const qItem of activeExamSession.questions) {
      const full = exerciseDetails[`${qItem.topic}:${qItem.num}`] || Object.values(exerciseDetails).find(x => x.num === qItem.num);
      if (full) {
        qItem.topic = full.topic || qItem.topic;
        if (!qItem.solution && full.sections) {
          qItem.solution = full.sections.filter(s => s.kind !== "hint").map(s => `### ${s.title}\n${s.md}`).join("\n\n");
          qItem.exam_traps = full.sections.filter(s => s.kind === "extra" || /trap/i.test(s.title)).map(s => s.md);
        }
      }
    }
  }

  // 1. SETUP VIEW (no active session or user chose to reset)
  if (!activeExamSession || q.new) {
    activeExamSession = null;
    saveActiveExamSession(null);
    clearInterval(examTimerInterval);

    $app.innerHTML = `
      <div class="page mock-exam-page">
        <div class="mock-head card">
          <div class="mock-hero">
            <h1>📝 Machine Learning 1 Mock Exam Simulator</h1>
            <p class="lead">Simulate real university exam conditions. Strict countdown timer, locked hints and solutions, and automated grading with your local AI course tutor upon submission.</p>
          </div>

          <div class="mock-presets-grid">
            <div class="preset-card card">
              <span class="preset-icon" aria-hidden="true">⚡</span>
              <h3>Mini Quiz</h3>
              <p class="muted small">Quick active recall check under time pressure.</p>
              <ul class="preset-details list small">
                <li><b>3 Questions</b> sampled across topics</li>
                <li><b>20 Minutes</b> timed countdown</li>
                <li>Instant AI solution grading</li>
              </ul>
              <button type="button" class="btn primary start-preset-btn" data-preset="quiz">Start Mini Quiz (20 min)</button>
            </div>

            <div class="preset-card card featured">
              <span class="preset-badge">Recommended</span>
              <span class="preset-icon" aria-hidden="true">⏱️</span>
              <h3>Midterm Sprint</h3>
              <p class="muted small">Balanced evaluation of core derivations and traps.</p>
              <ul class="preset-details list small">
                <li><b>5 Questions</b> across major topics</li>
                <li><b>45 Minutes</b> timed countdown</li>
                <li>Complete rubric breakdown</li>
              </ul>
              <button type="button" class="btn primary start-preset-btn" data-preset="midterm">Start Midterm Sprint (45 min)</button>
            </div>

            <div class="preset-card card">
              <span class="preset-icon" aria-hidden="true">🎓</span>
              <h3>Full Past Exam</h3>
              <p class="muted small">Comprehensive test replicating real university conditions.</p>
              <ul class="preset-details list small">
                <li><b>8 Questions</b> across all topics</li>
                <li><b>90 Minutes</b> timed countdown</li>
                <li>Full exam score & analytics</li>
              </ul>
              <button type="button" class="btn primary start-preset-btn" data-preset="final">Start Full Exam (90 min)</button>
            </div>
          </div>
        </div>

        <div class="card" style="margin-top:20px">
          <h3>📌 Exam Rules &amp; Best Practices</h3>
          <ul class="list small" style="line-height:1.7">
            <li><b>Locked Solutions:</b> Hints and solutions remain strictly locked until you submit or time runs out.</li>
            <li><b>Offline &amp; Safe:</b> Your answers auto-save to browser storage every second; closing or refreshing the tab will not lose your progress.</li>
            <li><b>AI Grading:</b> Upon submission, your local AI Tutor evaluates your derivations and points out missed exam traps.</li>
          </ul>
        </div>
      </div>
    `;

    document.querySelectorAll(".start-preset-btn").forEach(btn => {
      btn.onclick = () => {
        const preset = btn.dataset.preset;
        let count = 5, duration = 45 * 60;
        if (preset === "quiz") { count = 3; duration = 20 * 60; }
        else if (preset === "final") { count = 8; duration = 90 * 60; }

        // Sample random exercises from pool
        const pool = Object.values(exerciseDetails);
        const shuffled = pool.sort(() => 0.5 - Math.random());
        const selected = shuffled.slice(0, count);

        activeExamSession = {
          id: "exam_" + Date.now(),
          title: preset === "quiz" ? "Mini Quiz" : preset === "final" ? "Full Mock Exam" : "Midterm Sprint",
          totalSec: duration,
          remainingSec: duration,
          startedAt: Date.now(),
          currentIdx: 0,
          submitted: false,
          questions: selected.map(ex => {
            const sol = (ex.sections || []).filter(s => s.kind !== "hint").map(s => `### ${s.title}\n${s.md}`).join("\n\n");
            const traps = (ex.sections || []).filter(s => s.kind === "extra" || /trap/i.test(s.title)).map(s => s.md);
            return {
              topic: ex.topic || 1,
              num: ex.num,
              title: ex.title,
              task: ex.task,
              hints: ex.hints || (ex.sections || []).filter(s => s.kind === "hint"),
              solution: sol,
              exam_traps: traps
            };
          }),
          answers: {},
          grades: {}
        };

        saveActiveExamSession(activeExamSession);
        location.hash = "#/mock";
        route();
      };
    });

    return;
  }

  // 2. ACTIVE EXAM VIEW
  if (!activeExamSession.submitted) {
    const s = activeExamSession;
    const curIdx = s.currentIdx || 0;
    const qItem = s.questions[curIdx];

    function fmtTimer(sec) {
      const m = Math.floor(sec / 60);
      const rem = sec % 60;
      return `${m}:${rem < 10 ? "0" : ""}${rem}`;
    }

    $app.innerHTML = `
      <div class="page active-exam-page">
        <div class="exam-sticky-bar card">
          <div class="exam-bar-left">
            <span class="badge ${s.remainingSec < 300 ? "pill-no" : s.remainingSec < 600 ? "pill-warn" : "pill-ok"}" id="examClock">
              ⏱ ${fmtTimer(s.remainingSec)} remaining
            </span>
            <span class="exam-title-chip"><b>${esc(s.title)}</b></span>
          </div>

          <div class="exam-nav-tabs">
            ${s.questions.map((q, i) => `
              <button type="button" class="exam-tab-btn ${i === curIdx ? "active" : ""} ${s.answers[i] ? "answered" : ""}" data-idx="${i}">
                Q${i + 1} ${s.answers[i] ? "✓" : ""}
              </button>
            `).join("")}
          </div>

          <button type="button" class="btn pill-warn" id="submitExamBtn">Submit Exam →</button>
        </div>

        <div class="card exam-question-card" style="margin-top:16px">
          <div class="question-header">
            <div>
              <span class="badge b-T${qItem.topic}">Topic ${qItem.topic}</span>
              <span class="muted small" style="margin-left:8px">Question ${curIdx + 1} of ${s.questions.length} (10 Points)</span>
            </div>
            <h2>Exercise ${esc(qItem.num)}: ${esc(qItem.title)}</h2>
          </div>

          <div class="exam-task-box md">
            ${renderMarkdown(qItem.task, "")}
          </div>

          <div class="exam-locked-notice">
            🔒 <i>Hints and official solutions are locked during mock exams.</i>
          </div>

          <div class="exam-answer-area">
            <div class="answer-head">
              <label for="examAnswerInput"><b>Your Derivation &amp; Answer:</b></label>
              <div class="row" style="gap:8px">
                <button type="button" class="btn quiet small" id="dictateBtn">🎙️ Voice dictate</button>
                <span class="muted small" id="ansWordCount">0 words</span>
              </div>
            </div>
            <textarea class="exam-textarea input" id="examAnswerInput" rows="10" placeholder="Type your step-by-step mathematical reasoning, formulas, and conclusions here...">${esc(s.answers[curIdx] || "")}</textarea>
          </div>

          <div class="exam-footer-nav">
            <button type="button" class="btn quiet" id="prevQBtn" ${curIdx === 0 ? "disabled" : ""}>← Previous Question</button>
            <span class="sp"></span>
            <button type="button" class="btn primary" id="nextQBtn" ${curIdx === s.questions.length - 1 ? "disabled" : ""}>Next Question →</button>
          </div>
        </div>
      </div>
    `;

    // Wire timer
    clearInterval(examTimerInterval);
    examTimerInterval = setInterval(() => {
      s.remainingSec--;
      const clockEl = document.getElementById("examClock");
      if (clockEl) {
        clockEl.textContent = `⏱ ${fmtTimer(Math.max(0, s.remainingSec))} remaining`;
        if (s.remainingSec < 300) clockEl.className = "badge pill-no";
        else if (s.remainingSec < 600) clockEl.className = "badge pill-warn";
      }
      saveActiveExamSession(s);

      if (s.remainingSec <= 0) {
        clearInterval(examTimerInterval);
        alert("Time is up! Submitting your exam session now.");
        finishExam();
      }
    }, 1000);

    // Auto-save textarea answer
    const ta = document.getElementById("examAnswerInput");
    ta?.addEventListener("input", () => {
      s.answers[curIdx] = ta.value;
      saveActiveExamSession(s);
      const wc = (ta.value.trim().match(/\S+/g) || []).length;
      const countEl = document.getElementById("ansWordCount");
      if (countEl) countEl.textContent = `${wc} word${wc === 1 ? "" : "s"}`;
    });

    // Voice dictation
    const dictBtn = document.getElementById("dictateBtn");
    if (dictBtn && window.webkitSpeechRecognition) {
      const rec = new window.webkitSpeechRecognition();
      rec.continuous = true;
      rec.interimResults = false;
      let listening = false;
      dictBtn.onclick = () => {
        if (!listening) {
          rec.start();
          listening = true;
          dictBtn.textContent = "⏹ Stop recording";
          dictBtn.classList.add("pill-no");
        } else {
          rec.stop();
          listening = false;
          dictBtn.textContent = "🎙️ Voice dictate";
          dictBtn.classList.remove("pill-no");
        }
      };
      rec.onresult = (e) => {
        const transcript = e.results[e.results.length - 1][0].transcript;
        ta.value = (ta.value + " " + transcript).trim();
        ta.dispatchEvent(new Event("input"));
      };
    }

    // Question navigation tabs
    document.querySelectorAll(".exam-tab-btn").forEach(btn => {
      btn.onclick = () => {
        s.currentIdx = parseInt(btn.dataset.idx, 10);
        saveActiveExamSession(s);
        route();
      };
    });

    document.getElementById("prevQBtn").onclick = () => {
      if (s.currentIdx > 0) { s.currentIdx--; saveActiveExamSession(s); route(); }
    };
    document.getElementById("nextQBtn").onclick = () => {
      if (s.currentIdx < s.questions.length - 1) { s.currentIdx++; saveActiveExamSession(s); route(); }
    };

    function finishExam() {
      clearInterval(examTimerInterval);
      s.submitted = true;
      s.submittedAt = Date.now();
      saveActiveExamSession(s);
      route();
    }

    document.getElementById("submitExamBtn").onclick = () => {
      const answeredCount = Object.keys(s.answers).filter(k => s.answers[k]?.trim()).length;
      if (confirm(`Submit your exam? You have answered ${answeredCount} of ${s.questions.length} questions.`)) {
        finishExam();
      }
    };

    if (window.renderMathInElement) {
      try { window.renderMathInElement($app); } catch (_) {}
    }
    return;
  }

  // 3. RESULTS & AI GRADING VIEW (Exam submitted)
  const s = activeExamSession;
  const timeTakenMin = Math.round((s.totalSec - Math.max(0, s.remainingSec)) / 60);

  $app.innerHTML = `
    <div class="page exam-results-page">
      <div class="card exam-results-header">
        <div class="row">
          <div>
            <h1>🎉 Exam Completed: ${esc(s.title)}</h1>
            <p class="muted">Completed in <b>${timeTakenMin} minutes</b> · ${s.questions.length} Questions Reviewed</p>
          </div>
          <span class="sp"></span>
          <a href="#/mock?new=1" class="btn primary">Start New Mock Exam</a>
        </div>
      </div>

      <div class="exam-review-list">
        ${s.questions.map((q, idx) => {
          const userAns = s.answers[idx] || "";
          return `
            <article class="card exam-review-card" id="qReview_${idx}">
              <div class="review-head">
                <span class="badge b-T${q.topic}">Topic ${q.topic}</span>
                <h3>Question ${idx + 1}: ${esc(q.num)} — ${esc(q.title)}</h3>
              </div>

              <div class="md exam-review-task">
                <b>Problem Statement:</b>
                ${renderMarkdown(q.task, "")}
              </div>

              <div class="exam-review-student-ans">
                <b>Your Submitted Answer:</b>
                <div class="student-ans-text">${userAns ? esc(userAns) : '<i class="muted">(No answer was submitted for this question)</i>'}</div>
              </div>

              <details class="exam-solution-details" open>
                <summary><b>📖 Official Step-by-Step Solution &amp; Exam Traps</b></summary>
                <div class="md" style="margin-top:10px">
                  ${renderMarkdown(q.solution || "No solution text available.", "")}
                </div>
                ${q.exam_traps && q.exam_traps.length ? `
                  <div class="exam-traps-box" style="margin-top:10px">
                    <b>⚠️ Common Exam Traps:</b>
                    <ul>${q.exam_traps.map(t => `<li>${renderMarkdown(t, "")}</li>`).join("")}</ul>
                  </div>
                ` : ""}
              </details>

              <div class="ai-grade-box" id="aiGradeBox_${idx}">
                <div class="row">
                  <button type="button" class="btn quiet ai-grade-btn" data-idx="${idx}">🤖 Grade with Local AI Tutor</button>
                  <span class="sp"></span>
                  <div class="self-score-wrap">
                    <label>Score: </label>
                    <input type="number" min="0" max="10" class="score-input" value="${s.grades[idx] || 0}" data-idx="${idx}"> / 10
                  </div>
                </div>
                <div class="ai-grade-result md" id="aiGradeResult_${idx}" style="display:none"></div>
              </div>
            </article>
          `;
        }).join("")}
      </div>
    </div>
  `;

  // Wire AI Grading per question
  document.querySelectorAll(".ai-grade-btn").forEach(btn => {
    btn.onclick = async () => {
      const idx = parseInt(btn.dataset.idx, 10);
      const q = s.questions[idx];
      const userAns = s.answers[idx] || "";
      const resultEl = document.getElementById(`aiGradeResult_${idx}`);
      if (!resultEl) return;

      btn.disabled = true;
      btn.textContent = "⏳ Grading with local AI…";
      resultEl.style.display = "block";
      resultEl.innerHTML = "<div class='loading'>Evaluating derivation against official marking rubric…</div>";

      try {
        const res = await fetch("api/assistant/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-TaskDashboard": "1" },
          body: JSON.stringify({
            messages: [{
              role: "user",
              content: `You are an expert exam grader for university Machine Learning 1. Evaluate the student's answer for Exercise ${q.num}: "${q.title}".\n\nTask:\n${q.task}\n\nOfficial Solution:\n${q.solution}\n\nStudent Answer:\n${userAns || "(No answer provided)"}\n\nPlease output:\n1. **Estimated Score:** X / 10 points\n2. **What was correct:** key steps accurately justified\n3. **What was missed / errors:** mistakes, missing steps, or notation slips\n4. **Exam Advice:** how to score full 10/10 marks on this question.`
            }],
            model: "qwen2.5:7b"
          })
        });

        if (!res.ok) throw new Error("Could not reach local model");

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "", accumulated = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split("\n\n");
          buffer = parts.pop();
          for (const part of parts) {
            for (const line of part.split("\n")) {
              if (line.startsWith("data: ")) {
                const raw = line.slice(6).trim();
                if (raw === "[DONE]") break;
                try {
                  const j = JSON.parse(raw);
                  if (j.delta) {
                    accumulated += j.delta;
                    resultEl.innerHTML = renderMarkdown(accumulated, "");
                  }
                } catch (_) {}
              }
            }
          }
        }
        btn.textContent = "✓ Graded";
      } catch (err) {
        resultEl.innerHTML = `<p class="no">Grading error: ${esc(err.message)}</p>`;
        btn.textContent = "Retry Grading";
        btn.disabled = false;
      }
    };
  });

  // Wire score inputs
  document.querySelectorAll(".score-input").forEach(inp => {
    inp.onchange = () => {
      const idx = parseInt(inp.dataset.idx, 10);
      s.grades[idx] = parseInt(inp.value, 10) || 0;
      saveActiveExamSession(s);
    };
  });

  if (window.renderMathInElement) {
    try { window.renderMathInElement($app); } catch (_) {}
  }
}


initLayoutResizers();
init();
