---
title: Eigen cloudservers koppelen aan UpCloud Managed Kubernetes
date: 2026-06-22
summary: UpCloud Kubernetes Service (UKS) biedt een beheerd control plane. Je kunt echter ook losse cloudservers direct koppelen, buiten het mechanisme van nodegroepen. Zo werkt het.
tags:
  - Kubernetes
  - UpCloud
  - cloud-init
  - Networking
  - Cilium
---

UpCloud Kubernetes Service (UKS) biedt een beheerd control plane. Je schaalt capaciteit via nodegroepen met de UKS-API. Maar je kunt ook afzonderlijke cloudservers direct koppelen, buiten het mechanisme van nodegroepen.

Ik heb dit end-to-end getest op een UKS 1.35-cluster.

## Waarom zou je dit doen?

Tools zoals Karpenter hebben deze mogelijkheid nodig. Karpenter voorziet servers één voor één en kiest per workload het meest kostenefficiënte plan. Zonder de mogelijkheid om willekeurige VM's te koppelen, kan Karpenter niet met UKS werken.

En ook gewoon omdat het een leuk experiment is.

## Hoe het werkt

Maak een VM aan met `POST /server`, koppel deze aan het privénetwerk van het cluster en start kubelet direct met `--cloud-provider=external`. De VM registreert zich bij het control plane zodra kubelet start. Cilium implementeert zijn DaemonSet op de node en pods worden binnen een minuut of twee gepland.

De belangrijkste vereiste: de VM moet in dezelfde regio als het cluster staan. Privénetwerken van UpCloud UKS SDN lopen niet over regio's heen. Een VM in `fi-hel1` kan niet deelnemen aan een privénetwerk in `de-fra1`.

## De test

Ik heb twee tests gedraaid op een UKS 1.35-cluster met Cilium CNI en twee bestaande nodes.

### Test 1: alleen een openbaar netwerk gebruiken

Ik heb een CLOUDNATIVE-1xCPU-4GB-VM aangemaakt met de UpCloud K8s 1.35-template, met alleen public- en utility-interfaces. Het cloud-init-script voerde `kubeadm join` uit tegen het openbare API-serverendpoint.

De node registreerde zich wel, wat zichtbaar was in `kubectl get nodes`, maar bleef `NotReady`. Het interne endpoint van de API-server (`:6443`) was van buiten het UKS-netwerk niet bereikbaar, en Cilium kon het control plane niet bereiken om te initialiseren.

### Test 2: het privé-UKS-netwerk koppelen

Ik heb een tweede VM aangemaakt met de UpCloud K8s 1.35-template. Dit keer heb ik deze aan het privénetwerk van het cluster (`10.0.0.0/24`) gekoppeld met `--network "type=private,network=<uks-network-uuid>"`.

Het cloud-init-script schreef de kubelet-certificaat- en configuratiebestanden, en startte daarna kubelet direct met `--cloud-provider=external` en `--register-with-taints=node.cluster.x-k8s.io/uninitialized:NoSchedule` tegen het interne API-serverendpoint (`:6443`). Het interne endpoint was onmiddellijk bereikbaar via het privénetwerk.

Binnen 90 seconden bereikte de node de status `Ready`, met Cilium geïmplementeerd:

```bash
NAME               STATUS   ROLES    VERSION   AGE
custom-worker-01   Ready    <none>   v1.35.6   3m15s
```

Ik heb een nginx-pod gepland en de connectiviteit geverifieerd.

## Stap voor stap

### 1. Kubelet-clientcertificaat genereren (handmatige CSR)

UKS schakelt authenticatie met bootstrap-tokens niet in, dus een token voor `kubeadm join` werkt niet. Genereer in plaats daarvan een kubelet-clientcertificaat op je beheermachine:

```bash
NODE_NAME="custom-worker-01"
openssl genrsa -out /tmp/kubelet-client.key 2048
openssl req -new -key /tmp/kubelet-client.key \
  -subj "/CN=system:node:${NODE_NAME}/O=system:nodes" \
  | base64 -w0 > /tmp/csr.b64

CSR_B64=$(cat /tmp/csr.b64)
cat <<EOF | kubectl create -f -
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: kubelet-${NODE_NAME}
spec:
  request: ${CSR_B64}
  signerName: kubernetes.io/kube-apiserver-client-kubelet
  usages:
  - digital signature
  - key encipherment
  - client auth
EOF

sleep 3
kubectl get csr kubelet-${NODE_NAME} \
  -o jsonpath='{.status.certificate}' | base64 -d > /tmp/kubelet-client.crt

# Combine cert + key into one file (UKS convention)
cat /tmp/kubelet-client.crt /tmp/kubelet-client.key > /tmp/kubelet-client.pem
```

### 2. Cluster-CA extraheren en certificaten coderen

```bash
# Extract the cluster CA
kubectl config view --minify --raw \
  -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' \
  | base64 -d > /tmp/ca.crt

# Base64-encode for embedding in cloud-init
CA_B64=$(base64 -w0 < /tmp/ca.crt)
CERT_B64=$(base64 -w0 < /tmp/kubelet-client.pem)
echo "CA_B64: ${CA_B64}"
echo "CERT_B64: ${CERT_B64}"
```

### 3. Cloud-init-script opslaan voor gebruik bij het aanmaken van de VM

Vervang `<CA_B64>` en `<CERT_B64>` door de waarden uit stap 2. Vervang `<INTERNAL_API_ENDPOINT>` door de hostnaam van de interne API-server en `<NODE_NAME>` door de beoogde nodenaam (deze moet overeenkomen met de hostnaam van de UpCloud-VM).

```yaml
#cloud-config

write_files:
  - path: /etc/kubernetes/pki/ca.crt
    encoding: base64
    content: <CA_B64>

  - path: /var/lib/kubelet/pki/kubelet-client-current.pem
    encoding: base64
    content: <CERT_B64>
    permissions: "0600"

  - path: /etc/kubernetes/kubelet.conf
    content: |
      apiVersion: v1
      kind: Config
      clusters:
      - cluster:
          certificate-authority: /etc/kubernetes/pki/ca.crt
          server: https://<INTERNAL_API_ENDPOINT>:6443
        name: default-cluster
      contexts:
      - context:
          cluster: default-cluster
          namespace: default
          user: default-auth
        name: default-context
      current-context: default-context
      users:
      - name: default-auth
        user:
          client-certificate: /var/lib/kubelet/pki/kubelet-client-current.pem
          client-key: /var/lib/kubelet/pki/kubelet-client-current.pem

  - path: /var/lib/kubelet/config.yaml
    content: |
      apiVersion: kubelet.config.k8s.io/v1beta1
      kind: KubeletConfiguration
      authentication:
        anonymous:
          enabled: false
        webhook:
          cacheTTL: 0s
          enabled: true
        x509:
          clientCAFile: /etc/kubernetes/pki/ca.crt
      authorization:
        mode: Webhook
        webhook:
          cacheAuthorizedTTL: 0s
          cacheUnauthorizedTTL: 0s
      cgroupDriver: systemd
      clusterDNS:
      - 10.96.0.10
      clusterDomain: cluster.local
      containerRuntimeEndpoint: unix:///var/run/containerd/containerd.sock
      healthzBindAddress: 127.0.0.1
      healthzPort: 10248
      imageGCHighThresholdPercent: 85
      logging:
        verbosity: 0
      resolvConf: /run/systemd/resolve/resolv.conf
      rotateCertificates: true
      staticPodPath: /etc/kubernetes/manifests

runcmd:
  - mkdir -p /etc/kubernetes/pki /var/lib/kubelet/pki /etc/kubernetes/manifests
  - systemctl daemon-reload
  - >
    kubelet \
      --kubeconfig=/etc/kubernetes/kubelet.conf \
      --config=/var/lib/kubelet/config.yaml \
      --hostname-override=<NODE_NAME> \
      --address=<VM_PRIVATE_IP> \
      --cloud-provider=external \
      --register-with-taints=node.cluster.x-k8s.io/uninitialized:NoSchedule \
      --cgroup-driver=systemd
```

### 4. UKS-netwerk-UUID vinden

```bash
upctl kubernetes show <cluster-name>
```

Zoek naar `Network UUID` in de uitvoer. Of haal het op uit een bestaande node:

```bash
kubectl get node <existing-node> -o jsonpath='{.metadata.annotations}' | grep upcloud-vm-private-nw-uuid
```

### 5. De VM aanmaken

```bash
upctl server create \
  --zone de-fra1 \
  --hostname custom-worker-01 \
  --title "custom-worker-01" \
  --plan "CLOUDNATIVE-1xCPU-4GB" \
  --os "01000000-0000-4000-8000-000160150100" \
  --ssh-keys ~/.ssh/id_ed25519.pub \
  --network "type=public" \
  --network "type=utility" \
  --network "type=private,network=<uks-network-uuid>" \
  --enable-metadata \
  --user-data "$(cat cloud-init.yaml)" \
  --wait
```

Je zone moet overeenkomen met de zone van het cluster. Gebruik de UpCloud K8s-template-UUID (`01000000-0000-4000-8000-000160150100`) voor `--os`. De `--hostname` moet overeenkomen met de `<NODE_NAME>` die je in de CSR en het cloud-init-script hebt gebruikt — de UKS CCM koppelt nodes aan VM's op basis van hostnaam.

### 6. Verifiëren

```bash
kubectl get nodes -o wide
```

## Opmerkingen

1. **Je VM moet dezelfde regio hebben als het cluster.** SDN-privénetwerken zijn regio-gebonden. Koppelingen tussen regio's zijn niet mogelijk.
2. **De API-serverpoort verschilt per context.** Het interne endpoint luistert op `6443`. De openbare load balancer gebruikt `7443`. VM's op het privénetwerk moeten `6443` gebruiken.
3. **De CA-hash in de ConfigMap `cluster-info` klopt mogelijk niet.** Ik heb de werkelijke certhash uit de API-server gehaald: `openssl s_client -connect <host>:6443 </dev/null 2>/dev/null | openssl x509 -pubkey -noout | sha256sum`.
4. **Debian zet CNI-plugins op de verkeerde plek.** Kubelet zoekt in `/usr/lib/cni`. Cilium installeert naar `/opt/cni/bin`. De UpCloud K8s-template regelt dit met een symlink. Gebruik je een gewone Debian-template, voeg dan `ln -sf /opt/cni/bin /usr/lib/cni` toe aan cloud-init.
5. **Stel `--node-ip` niet in.** Met `--cloud-provider=external` regelt de CCM de node-IP's. Handmatig `--node-ip` instellen interfereert met de initialisatie van de CCM. De vlag `--address` in het script bepaalt welk IP kubelet bindt (het privé-SDN-IP). Controleer de interfacenummering door `ip addr` uit te voeren op een bestaande UKS-node — `eth3` is gebruikelijk, maar kan verschillen.
6. **Bootstrap-tokens werken niet.** UKS schakelt `--enable-bootstrap-token-auth` niet in op de API-server, en kubeadm v1.35 heeft een JWS-retry-loopbug. Gebruik daarom de bovenstaande certificaatmethode op basis van een CSR in plaats van `kubeadm join`.
