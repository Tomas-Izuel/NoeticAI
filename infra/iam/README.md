# IAM artifacts

Read-only AWS audit tools (this rollout's only available AWS access — no
mutating calls were made) found the following **already provisioned**:

- `noeticai-ec2-role` (trust: `ec2.amazonaws.com`), with `noeticai-ec2-policy`
  (customer-managed, 1 attachment) + AWS-managed `CloudWatchAgentServerPolicy`
  and `AmazonSSMManagedInstanceCore` attached.
- `noeticai-github-deploy` (trust: GitHub OIDC, restricted to
  `repo:Tomas-Izuel/NoeticAI:ref:refs/heads/prod`), currently with **zero**
  attached or inline policies.
- `noeticai-ec2-policy`'s actual statements could not be read (the awsmcp
  toolset exposes `iam_get_policy` for metadata only, not
  `iam:GetPolicyVersion` for the document body). `iam_simulate_principal_policy`
  against `noeticai-ec2-role` shows `bedrock:InvokeModel(+Stream)` and
  `s3:GetObject/PutObject/DeleteObject/ListBucket` on `noeticai-docs-prod`
  all evaluate to **allowed** already — meaning the existing policy may
  already cover most of what `noeticai-server-policy.json` below asks for.
  **Human action:** run
  `aws iam get-policy-version --policy-arn arn:aws:iam::445363793757:policy/noeticai-ec2-policy --version-id v2`
  and diff its `Resource` scoping against `noeticai-server-policy.json`. If
  it's already least-privilege-scoped to the 4 model ids + this bucket, you
  can leave it as-is; if it's broader (e.g. `Resource: "*"`), replace it with
  this file's content via `aws iam create-policy-version`.

## Files

- `noeticai-server-policy.json` — the policy this rollout recommends for the
  EC2 instance role: Bedrock `InvokeModel`/`InvokeModelWithResponseStream` on
  the 4 model ids (Nova Pro/Lite/Micro, Titan Embed v2) and their `us.*`
  cross-region inference profiles, plus S3 object CRUD + list on
  `noeticai-docs-prod`.
- `noeticai-server-trust-policy.json` — trust policy for an EC2 instance
  role (only needed if creating a *new* role from scratch; `noeticai-ec2-role`
  already has this exact trust statement).
- `noeticai-github-deploy-policy.json` — **fixes a real gap found in the
  audit**: `.github/workflows/deploy.yml` already calls `aws ssm send-command`
  / `aws ssm get-command-invocation` against `i-027491d6c98df7dfc` to deploy,
  but `noeticai-github-deploy` (the OIDC role that workflow assumes) has no
  policies attached at all — that step would fail with AccessDenied today.
  This policy grants exactly `ssm:SendCommand` (scoped to the instance +
  the `AWS-RunShellScript` document), `ssm:GetCommandInvocation` /
  `ssm:ListCommandInvocations` (these SSM read actions don't support
  resource-level scoping, hence `Resource: "*"`), and `ec2:DescribeInstances`
  (also doesn't support resource-level scoping — AWS requires `Resource: "*"`
  for all EC2 Describe/List actions).

## Applying (human action — awsmcp tools here are read-only)

```bash
# 1. If noeticai-ec2-policy needs replacing (see the diff step above):
aws iam create-policy-version \
  --policy-arn arn:aws:iam::445363793757:policy/noeticai-ec2-policy \
  --policy-document file://infra/iam/noeticai-server-policy.json \
  --set-as-default

# 2. Confirm the instance profile is actually associated with the instance
#    (ec2_describe_instances didn't surface an IamInstanceProfile field —
#    verify and attach if missing):
aws ec2 describe-iam-instance-profile-associations \
  --filters Name=instance-id,Values=i-027491d6c98df7dfc
# If empty, associate it:
aws ec2 associate-iam-instance-profile \
  --instance-id i-027491d6c98df7dfc \
  --iam-instance-profile Name=<instance-profile-name-for-noeticai-ec2-role>

# 3. Fix the github-deploy gap:
aws iam put-role-policy \
  --role-name noeticai-github-deploy \
  --policy-name noeticai-github-deploy-inline \
  --policy-document file://infra/iam/noeticai-github-deploy-policy.json
# (an inline policy is fine here — this role has no other policies to manage
# as a set; switch to a managed policy later if it grows.)
```

## Reminder

Retire `noeticai-bootstrap` (the IAM user used for this audit and for all
initial provisioning) from operational use once the above roles are
confirmed working end-to-end — per the plan, it should not be the credential
any running system uses.
