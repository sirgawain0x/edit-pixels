terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "6.50.0"
    }
  }
}
variable "project" { type = string }
variable "region" { type = string }
variable "origin" { type = string }
variable "database" { type = string }
variable "api_identity" { type = string }
variable "image" { type = string }
variable "seed_hosts" { type = string }
variable "gemini_model" { type = string }
variable "secret_ids" {
  type = object({
    MUSE_API_KEY             = string
    HIGGSFIELD_CREDENTIALS   = string
    UPSTASH_REDIS_REST_URL   = string
    UPSTASH_REDIS_REST_TOKEN = string
  })
}
provider "google" {
  project = var.project
  region  = var.region
}
data "google_project" "current" {}
resource "google_service_account" "worker" { account_id = "director-takes-worker" }
resource "google_service_account" "caller" { account_id = "director-takes-invoker" }
locals {
  worker_url = "https://director-takes-${data.google_project.current.number}.${var.region}.run.app"
}
resource "google_storage_bucket" "takes" {
  name                        = "${var.project}-director-takes"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  cors {
    origin          = [var.origin]
    method          = ["PUT"]
    response_header = ["Content-Type", "Range"]
    max_age_seconds = 300
  }
  lifecycle_rule {
    condition {
      age            = 1
      matches_prefix = ["inputs/"]
    }
    action { type = "Delete" }
  }
  lifecycle_rule {
    condition {
      age            = 30
      matches_prefix = ["renders/"]
    }
    action { type = "Delete" }
  }
}
resource "google_storage_bucket_iam_member" "objects" {
  for_each = { api = var.api_identity, worker = google_service_account.worker.email }
  bucket   = google_storage_bucket.takes.name
  role     = "roles/storage.objectUser"
  member   = "serviceAccount:${each.value}"
}
resource "google_secret_manager_secret_iam_member" "credentials" {
  for_each  = var.secret_ids
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.worker.email}"
}
resource "google_project_iam_member" "worker" {
  for_each = toset(["roles/datastore.user", "roles/aiplatform.user"])
  project  = var.project
  role     = each.value
  member   = "serviceAccount:${google_service_account.worker.email}"
}
resource "google_cloud_tasks_queue" "providers" {
  for_each = { muse = 1, seedance = 3, review = 2 }
  name     = "takes-${each.key}"
  location = var.region
  rate_limits {
    max_concurrent_dispatches = each.value
    max_dispatches_per_second = each.key == "muse" ? 0.13 : 0.5
  }
  retry_config {
    max_attempts = 5
    min_backoff  = "15s"
    max_backoff  = "300s"
  }
}
resource "google_cloud_tasks_queue_iam_member" "enqueue" {
  for_each = { for item in setproduct(["api", "worker"], ["muse", "review", "seedance"]) : join("-", item) => item }
  name     = google_cloud_tasks_queue.providers[each.value[1]].name
  location = var.region
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${each.value[0] == "api" ? var.api_identity : google_service_account.worker.email}"
}
resource "google_service_account_iam_member" "act_as_caller" {
  for_each           = { api = var.api_identity, worker = google_service_account.worker.email }
  service_account_id = google_service_account.caller.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${each.value}"
}
resource "google_cloud_run_v2_service" "worker" {
  name       = "director-takes"
  location   = var.region
  depends_on = [google_secret_manager_secret_iam_member.credentials]
  template {
    service_account                  = google_service_account.worker.email
    timeout                          = "240s"
    max_instance_request_concurrency = 2
    scaling { max_instance_count = 5 }
    containers {
      image = var.image
      resources { limits = { memory = "2Gi", cpu = "1" } }
      dynamic "env" {
        for_each = { GOOGLE_CLOUD_PROJECT = var.project, FIRESTORE_DATABASE_ID = var.database, TAKES_REGION = var.region, TAKES_TASK_IDENTITY = google_service_account.caller.email, TAKES_WORKER_URL = local.worker_url, TAKES_BUCKET = google_storage_bucket.takes.name, TAKES_SEED_HOSTS = var.seed_hosts, TAKES_GEMINI_MODEL = var.gemini_model, TAKES_ORIGIN = var.origin }
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.secret_ids
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }
}
resource "google_cloud_run_v2_service_iam_member" "invoke" {
  name     = google_cloud_run_v2_service.worker.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.caller.email}"
}
resource "google_cloud_scheduler_job" "recover" {
  name       = "director-takes-recovery"
  region     = var.region
  schedule   = "* * * * *"
  depends_on = [google_cloud_run_v2_service_iam_member.invoke]
  http_target {
    http_method = "POST"
    uri         = "${local.worker_url}/sweep"
    oidc_token {
      service_account_email = google_service_account.caller.email
      audience              = local.worker_url
    }
  }
}
output "worker_url" { value = local.worker_url }
output "caller" { value = google_service_account.caller.email }
output "bucket" { value = google_storage_bucket.takes.name }
