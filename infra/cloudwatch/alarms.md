# CloudWatch alarms — go-live minimum set

Etapa 5 of the rollout plan asks for "basic alarms: CPU/memoria EC2, 5xx del
server, throttling de Bedrock." This is the minimum, beta-appropriate set —
not a full observability build-out (that's Fase 7g / "diferible" per the
plan). All commands assume `AWS_REGION=us-east-1` and the
`noeticai-bootstrap` (or successor) credentials are configured locally.

An SNS topic is the cheapest, most portable notification target (email or
Slack-via-webhook subscriber) and doesn't require standing up anything else.
Create it once:

```bash
aws sns create-topic --name noeticai-alarms --region us-east-1
# Note the returned TopicArn, subscribe an email:
aws sns subscribe \
  --topic-arn arn:aws:sns:us-east-1:445363793757:noeticai-alarms \
  --protocol email --notification-endpoint you@example.com
# Confirm the subscription email before alarms will actually notify you.
```

Below, `$TOPIC_ARN` = `arn:aws:sns:us-east-1:445363793757:noeticai-alarms`.

## 1. EC2 CPU (instance-level, via the default EC2 metric — no CloudWatch
   Agent needed)

```bash
aws cloudwatch put-metric-alarm \
  --alarm-name noeticai-ec2-cpu-high \
  --namespace AWS/EC2 --metric-name CPUUtilization \
  --dimensions Name=InstanceId,Value=i-027491d6c98df7dfc \
  --statistic Average --period 300 --evaluation-periods 3 \
  --threshold 80 --comparison-operator GreaterThanThreshold \
  --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC_ARN"
```

## 2. EC2 memory (requires the CloudWatch Agent — noeticai-ec2-role already
   has `CloudWatchAgentServerPolicy` attached per the AWS audit, so only the
   agent install + config is left; this is a human, on-box step)

```bash
# On the instance (via SSM Session Manager, not SSH):
aws ssm start-session --target i-027491d6c98df7dfc
sudo yum install -y amazon-cloudwatch-agent
sudo amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s \
  -c default   # or point -c at a config JSON with mem_used_percent enabled
```

Then, once the agent is reporting the `CWAgent` namespace's
`mem_used_percent` metric:

```bash
aws cloudwatch put-metric-alarm \
  --alarm-name noeticai-ec2-mem-high \
  --namespace CWAgent --metric-name mem_used_percent \
  --dimensions Name=InstanceId,Value=i-027491d6c98df7dfc \
  --statistic Average --period 300 --evaluation-periods 3 \
  --threshold 85 --comparison-operator GreaterThanThreshold \
  --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC_ARN"
```

## 3. Server 5xx rate

There is no ALB in front of the server (Caddy on the box terminates TLS),
so there's no `AWS/ApplicationELB` 5xx metric to alarm on directly. Two
options, cheapest first:

**Option A (recommended for beta): log-based metric filter on Caddy's JSON
access log**, shipped to CloudWatch Logs via the agent (same install as
step 2 — add a `logs` section to the CloudWatch Agent config pointing at
Caddy's log file, e.g. `/var/log/caddy/api.noeticai.example.log`, per the
`log` directive already in infra/Caddyfile):

```bash
aws logs put-metric-filter \
  --log-group-name noeticai-caddy-access \
  --filter-name noeticai-5xx \
  --filter-pattern '{ $.status >= 500 }' \
  --metric-transformations \
    metricName=Server5xxCount,metricNamespace=NoeticAI,metricValue=1,defaultValue=0

aws cloudwatch put-metric-alarm \
  --alarm-name noeticai-server-5xx-high \
  --namespace NoeticAI --metric-name Server5xxCount \
  --statistic Sum --period 300 --evaluation-periods 1 \
  --threshold 10 --comparison-operator GreaterThanThreshold \
  --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC_ARN"
```

**Option B (deferred, Fase 7g):** structured logging (pino) → CloudWatch
Logs directly from the server process, with a metric filter on
`level:"error"` or an explicit `status>=500` field. More precise (app-level,
not just Caddy's proxy view) but requires the pino→CloudWatch wiring the
plan explicitly defers.

## 4. Bedrock throttling

Bedrock's `ThrottlingException` / rate-limit responses are surfaced via the
`Invocations` and error-count metrics in the `AWS/Bedrock` namespace,
per-model. Alarm on the `InvocationThrottles` metric for each of the 4
model ids used in production:

```bash
for MODEL_ID in amazon.nova-pro-v1:0 amazon.nova-lite-v1:0 amazon.nova-micro-v1:0 amazon.titan-embed-text-v2:0; do
  SAFE_NAME=$(echo "$MODEL_ID" | tr ':.' '--')
  aws cloudwatch put-metric-alarm \
    --alarm-name "noeticai-bedrock-throttle-${SAFE_NAME}" \
    --namespace AWS/Bedrock --metric-name InvocationThrottles \
    --dimensions Name=ModelId,Value="$MODEL_ID" \
    --statistic Sum --period 300 --evaluation-periods 1 \
    --threshold 1 --comparison-operator GreaterThanOrEqualToThreshold \
    --treat-missing-data notBreaching \
    --alarm-actions "$TOPIC_ARN"
done
```

This is exactly the signal that should trigger filing the quota-increase
support tickets called out in the runbook (Nova Lite / Nova Micro
on-demand requests-per-minute and tokens-per-minute, ~5x default) — treat
a firing alarm here as "the quota increase didn't land yet or wasn't
enough," not just noise to silence.

## Verifying alarms after creation

```bash
aws cloudwatch describe-alarms --alarm-name-prefix noeticai- --region us-east-1
```

## What's intentionally NOT here (Fase 7g / post-launch, per the plan)

- Per-org spend-cap alarms on `cost_events` (needs a scheduled query/Lambda —
  cost_events exists as of this rollout, see 04-aws-rollout.md §Cost
  tracking, but the alerting layer on top of it is future work).
- A full CloudWatch dashboard.
- pino-to-CloudWatch structured app logging (Option B above).
